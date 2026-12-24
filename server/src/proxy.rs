//! The reverse proxy in front of Aethertap. With its address set, only it may connect, and the
//! visitor's own address is read from the header it writes; with none set, the header is ignored,
//! since anyone could write it.

use std::net::{IpAddr, SocketAddr};
use std::sync::Mutex;

use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::AppState;

/// The environment variable that names the proxy: one address, or several with commas between.
pub const VARIABLE: &str = "AETHERTAP_PROXY";

/// The addresses in the variable's text; an empty text is no proxy. A text that is not an address
/// is refused, so a typing mistake stops the start rather than open the server.
pub fn parse(text: &str) -> Result<Vec<IpAddr>, String> {
    text.split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(|part| {
            part.parse::<IpAddr>()
                .map_err(|_| format!("{VARIABLE}: {part} is not an IP address"))
        })
        .collect()
}

/// The visitor's address as the proxy wrote it: the last one in the last `X-Forwarded-For`, the only
/// one the proxy added itself. The ones before it came with the request and prove nothing.
fn visitor(headers: &HeaderMap) -> Option<IpAddr> {
    headers
        .get_all("x-forwarded-for")
        .iter()
        .next_back()?
        .to_str()
        .ok()?
        .rsplit(',')
        .next()?
        .trim()
        .parse()
        .ok()
}

/// Refuses a connection that is not the proxy's, then puts the visitor's address where every route
/// reads it, so the sign in throttle counts each visitor apart.
pub async fn only(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    if state.proxies.is_empty() {
        return next.run(req).await;
    }
    let peer = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0);
    let Some(peer) = peer.filter(|p| state.proxies.contains(&p.ip().to_canonical())) else {
        refused(peer.map(|p| p.ip().to_canonical()));
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    };
    if let Some(ip) = visitor(req.headers()) {
        req.extensions_mut()
            .insert(ConnectInfo(SocketAddr::new(ip, peer.port())));
    }
    next.run(req).await
}

/// Names a refused address in the log, so a wrong proxy address is easy to put right; the same one
/// again says nothing, so a flood does not fill the log.
fn refused(peer: Option<IpAddr>) {
    static LAST: Mutex<Option<IpAddr>> = Mutex::new(None);
    let Ok(mut last) = LAST.lock() else { return };
    if let Some(ip) = peer.filter(|ip| *last != Some(*ip)) {
        tracing::warn!("Refused a connection from {ip}: {VARIABLE} does not name it");
        *last = Some(ip);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_variable_takes_addresses_and_nothing_else() {
        assert_eq!(parse(""), Ok(Vec::new()));
        assert_eq!(parse("192.0.2.4, 2001:db8::1").unwrap().len(), 2);
        assert!(parse("caddy.lan").is_err());
    }

    #[test]
    fn only_the_address_the_proxy_added_counts() {
        let mut headers = HeaderMap::new();
        assert_eq!(visitor(&headers), None);
        headers.append("x-forwarded-for", "1.1.1.1, 203.0.113.7".parse().unwrap());
        assert_eq!(visitor(&headers), "203.0.113.7".parse().ok());
        // A second header, the one the proxy wrote, wins over the one sent with the request.
        headers.append("x-forwarded-for", "203.0.113.8".parse().unwrap());
        assert_eq!(visitor(&headers), "203.0.113.8".parse().ok());
    }
}
