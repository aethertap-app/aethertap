#![forbid(unsafe_code)]

use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use aethertap::error::AppError;
use aethertap::identity::{NAME, VERSION};
use aethertap::{auth, backups, db, http, images, logs, outside, proxy, serve};

/// The hourly check's wait.
const HOUR: u64 = 60 * 60;

const USAGE: &str = "Usage: aethertap [serve] [--data DIR] [--port PORT]
       aethertap reset-account [--data DIR]

reset-account resets the admin account: a new one-time password, its sessions dropped.

AETHERTAP_PROXY names the reverse proxy's IP address (several with commas). With it set, only the
proxy may connect; with it empty, anyone who reaches the port may.";

struct Args {
    command: Command,
    data: PathBuf,
    port: u16,
}

enum Command {
    Serve,
    ResetAccount,
}

fn parse(mut args: impl Iterator<Item = String>) -> Result<Args, String> {
    let mut parsed = Args {
        command: Command::Serve,
        data: PathBuf::from("/data"),
        port: 8380,
    };
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "serve" => parsed.command = Command::Serve,
            "reset-account" => parsed.command = Command::ResetAccount,
            "--data" => parsed.data = args.next().ok_or("--data needs a folder")?.into(),
            "--port" => {
                parsed.port = args
                    .next()
                    .ok_or("--port needs a number")?
                    .parse()
                    .map_err(|_| "--port needs a number")?;
            }
            "-h" | "--help" => return Err(String::new()),
            other => return Err(format!("Unknown argument {other}")),
        }
    }
    Ok(parsed)
}

#[tokio::main]
async fn main() -> ExitCode {
    let args = match parse(std::env::args().skip(1)) {
        Ok(a) => a,
        Err(message) => {
            if !message.is_empty() {
                eprintln!("{message}");
            }
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    // The zone is read before the log starts, for the log's own times; a name that is no zone
    // stops the start, as a wrong proxy address does.
    if let Err(name) = aethertap::time::init() {
        eprintln!("TZ: {name} is not a time zone");
        return ExitCode::FAILURE;
    }
    logs::init(aethertap::time::zone().clone());
    let result = match args.command {
        Command::Serve => serve(&args).await,
        Command::ResetAccount => reset(&args).await,
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            tracing::error!("{e}");
            ExitCode::FAILURE
        }
    }
}

async fn serve(args: &Args) -> Result<(), String> {
    let proxies = proxy::parse(&std::env::var(proxy::VARIABLE).unwrap_or_default())?;
    let mut state = aethertap::start(&args.data).await.map_err(why)?;
    if proxies.is_empty() {
        tracing::info!(
            "{} is not set: anyone who reaches the port may connect",
            proxy::VARIABLE
        );
    } else {
        tracing::info!("only the proxy may connect: {proxies:?}");
    }
    state.proxies = proxies;
    // The picture cache, answers ten days out of date and old sessions are cleaned at once and
    // then once a day while the server runs.
    let tidying = state.clone();
    tokio::spawn(async move {
        loop {
            images::tidy(&tidying.data).await;
            tidying.outside.tidy(outside::STORE_CAP).await;
            if let Err(e) = auth::expire_sessions(&tidying.db).await {
                tracing::warn!("sessions: {e}");
            }
            tokio::time::sleep(Duration::from_secs(aethertap::time::DAY as u64)).await;
        }
    });
    // A backup is made whenever the newest one is older than a day. The check runs at once and
    // then once an hour, so a failed one is tried again an hour later.
    let backups_state = state.clone();
    tokio::spawn(async move {
        loop {
            if let Err(e) = backups::check(&backups_state).await {
                tracing::warn!("backups: {e}");
            }
            tokio::time::sleep(Duration::from_secs(HOUR)).await;
        }
    });
    let address = SocketAddr::from((Ipv4Addr::UNSPECIFIED, args.port));
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .map_err(|e| format!("port {}: {e}", args.port))?;
    tracing::info!("{NAME} {VERSION} on port {}", args.port);
    serve::serve(listener, http::app(state), serve::SILENCE, shutdown()).await;
    Ok(())
}

async fn reset(args: &Args) -> Result<(), String> {
    let pool = db::open(&args.data).await.map_err(why)?;
    auth::reset(&pool, &auth::Auth::default())
        .await
        .map_err(why)
}

async fn shutdown() {
    let interrupt = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    tokio::select! {
        () = interrupt => {},
        () = terminate => {},
    }
}

/// A start that fails says why in the log; the "Server error" shown to a browser says nothing.
fn why(e: AppError) -> String {
    match e {
        AppError::Internal(detail) => detail,
        other => other.to_string(),
    }
}
