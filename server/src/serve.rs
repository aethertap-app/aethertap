//! Serving the app over HTTP/1, with one rule of its own: a visitor whose request stops coming in
//! is not waited for.

use std::convert::Infallible;
use std::io::ErrorKind;
use std::net::SocketAddr;
use std::time::Duration;

use axum::Router;
use axum::extract::ConnectInfo;
use hyper::body::Incoming;
use hyper::service::{Service, service_fn};
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::server::graceful::GracefulShutdown;
use hyper_util::service::TowerToHyperService;
use tokio::net::TcpListener;
use tower_http::timeout::RequestBodyTimeoutLayer;

/// How long the rest of a request, or the next one on a kept connection, is waited for. The time a
/// request is being answered never counts.
pub const SILENCE: Duration = Duration::from_secs(30);

/// Serves `app` until `shutdown` ends, then lets the requests being answered finish. A request's
/// head must be in within `silence`, and its body may never pause for longer; the connection
/// closes otherwise.
pub async fn serve(
    listener: TcpListener,
    app: Router,
    silence: Duration,
    shutdown: impl Future<Output = ()>,
) {
    let app = TowerToHyperService::new(app.layer(RequestBodyTimeoutLayer::new(silence)));
    let mut http = hyper::server::conn::http1::Builder::new();
    http.timer(TokioTimer::new()).header_read_timeout(silence);
    let open = GracefulShutdown::new();
    let mut shutdown = std::pin::pin!(shutdown);
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            () = &mut shutdown => break,
        };
        let (stream, visitor) = match accepted {
            Ok(accepted) => accepted,
            Err(e) => {
                // One visitor gone before being let in is nothing; anything else, such as too many
                // open files, is given a moment to pass.
                if !matches!(
                    e.kind(),
                    ErrorKind::ConnectionRefused
                        | ErrorKind::ConnectionAborted
                        | ErrorKind::ConnectionReset
                ) {
                    tracing::error!("accepting a connection: {e}");
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                continue;
            }
        };
        let app = app.clone();
        let answer = service_fn(move |mut request: hyper::Request<Incoming>| {
            request
                .extensions_mut()
                .insert(ConnectInfo::<SocketAddr>(visitor));
            let answered = app.call(request);
            async move { Ok::<_, Infallible>(answered.await.unwrap_or_else(|never| match never {})) }
        });
        let connection = open.watch(http.serve_connection(TokioIo::new(stream), answer));
        tokio::spawn(async move {
            if let Err(e) = connection.await {
                tracing::debug!("connection: {e}");
            }
        });
    }
    drop(listener);
    open.shutdown().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{Body, Bytes};
    use axum::routing::{get, post};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;
    use tokio::sync::oneshot;
    use tokio::time::{Instant, sleep, timeout};

    const SHORT: Duration = Duration::from_millis(300);
    const BIG: usize = 8 * 1024 * 1024;

    /// A small app on a real port: its address, what stops it, and the task that ends once it has.
    async fn started() -> (SocketAddr, oneshot::Sender<()>, tokio::task::JoinHandle<()>) {
        let app = Router::new()
            .route(
                "/who",
                get(|ConnectInfo(who): ConnectInfo<SocketAddr>| async move { who.to_string() }),
            )
            .route(
                "/size",
                post(|body: Bytes| async move { body.len().to_string() }),
            )
            .route(
                "/slow",
                get(|| async {
                    sleep(SHORT * 3).await;
                    "slow answer"
                }),
            )
            .route("/big", get(|| async { Body::from(vec![b'x'; BIG]) }));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = listener.local_addr().unwrap();
        let (stop, stopped) = oneshot::channel();
        let served = tokio::spawn(serve(listener, app, SHORT, async {
            let _ = stopped.await;
        }));
        (at, stop, served)
    }

    async fn sent(at: SocketAddr, bytes: &str) -> TcpStream {
        let mut stream = TcpStream::connect(at).await.unwrap();
        stream.write_all(bytes.as_bytes()).await.unwrap();
        stream
    }

    /// Everything the server sends until it closes the connection, which it must do soon.
    async fn rest(stream: &mut TcpStream) -> String {
        let mut got = Vec::new();
        // A connection closed on unread bytes ends in a reset, which is closed all the same.
        let _ = timeout(Duration::from_secs(5), stream.read_to_end(&mut got))
            .await
            .expect("the connection was left open");
        String::from_utf8_lossy(&got).into_owned()
    }

    #[tokio::test]
    async fn a_connection_that_goes_silent_is_closed() {
        let (at, _stop, _served) = started().await;
        for part in [
            "",
            "GET /who HTTP/1.1\r\nHost: a",
            "POST /size HTTP/1.1\r\nHost: a\r\nContent-Length: 10\r\n\r\nabc",
        ] {
            let begun = Instant::now();
            let mut stream = sent(at, part).await;
            let got = rest(&mut stream).await;
            assert!(!got.contains("200 OK"), "{part:?} was answered: {got}");
            assert!(begun.elapsed() >= SHORT, "{part:?} was closed too early");
        }
    }

    #[tokio::test]
    async fn a_body_that_keeps_moving_is_read_whole_however_slow() {
        let (at, _stop, _served) = started().await;
        let mut stream = sent(
            at,
            "POST /size HTTP/1.1\r\nHost: a\r\nConnection: close\r\nContent-Length: 8\r\n\r\n",
        )
        .await;
        for _ in 0..8 {
            sleep(SHORT / 3).await;
            stream.write_all(b"x").await.unwrap();
        }
        let got = rest(&mut stream).await;
        assert!(
            got.starts_with("HTTP/1.1 200 OK") && got.ends_with('8'),
            "{got}"
        );
    }

    #[tokio::test]
    async fn a_visitor_waiting_for_the_server_is_never_cut_off() {
        let (at, _stop, _served) = started().await;
        let mut stream = sent(
            at,
            "GET /slow HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(rest(&mut stream).await.ends_with("slow answer"));
        // An answer larger than the socket holds, left unread for longer than the silence.
        let mut stream = sent(
            at,
            "GET /big HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n",
        )
        .await;
        sleep(SHORT * 3).await;
        assert!(rest(&mut stream).await.len() > BIG);
    }

    #[tokio::test]
    async fn the_app_is_told_the_visitors_address() {
        let (at, _stop, _served) = started().await;
        let mut stream = sent(
            at,
            "GET /who HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n",
        )
        .await;
        let me = stream.local_addr().unwrap().to_string();
        assert!(rest(&mut stream).await.ends_with(&me));
    }

    #[tokio::test]
    async fn stopping_lets_a_running_answer_finish() {
        let (at, stop, served) = started().await;
        let mut stream = sent(at, "GET /slow HTTP/1.1\r\nHost: a\r\n\r\n").await;
        sleep(SHORT / 3).await;
        stop.send(()).unwrap();
        assert!(rest(&mut stream).await.ends_with("slow answer"));
        timeout(Duration::from_secs(5), served)
            .await
            .expect("the server did not stop")
            .unwrap();
    }
}
