//! The router and the layers every request passes: security headers, the body cap, the CSRF
//! header and default deny.

use std::sync::Arc;

use axum::Json;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{Extensions, HeaderMap, HeaderValue, Method, StatusCode, Version, header};
use axum::middleware::{Next, from_fn, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde::Serialize;
use tower_http::compression::predicate::NotForContentType;
use tower_http::compression::{CompressionLayer, DefaultPredicate, Predicate};
use utoipa::openapi::OpenApi;
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use crate::auth::Hold;
use crate::error::{AppError, AppResult};
use crate::identity::{CSRF_HEADER, VERSION};
use crate::{
    AppState, auth, backups, combos, decks, devices, export, games, images, mpc, news, passkeys,
    players, precons, presets, prints, proxy, received, scryfall, settings, share, spoilers, totp,
    update, users, web,
};

/// Every body is capped before it is read.
pub const BODY_CAP: u64 = 1024 * 1024;

/// The only routes answered without a session.
pub const OPEN: &[(Method, &str)] = &[
    (Method::GET, "/api/health"),
    (Method::GET, "/api/auth/me"),
    (Method::POST, "/api/auth/sign-in"),
    (Method::POST, "/api/auth/sign-out"),
    (Method::POST, "/api/auth/passkey/sign-in/start"),
    (Method::POST, "/api/auth/passkey/sign-in/finish"),
];

/// The only routes a session signed in with the one-time password may use, besides the open ones:
/// setting the first password, and the strength probe that bar needs while choosing it.
const ONE_TIME_OK: &[&str] = &["/api/auth/password", "/api/auth/password/strength"];

/// The only routes a session that still owes two factor may use, besides the open ones.
const TOTP_DUE_OK: &[&str] = &["/api/auth/totp/start", "/api/auth/totp/confirm"];

#[derive(Serialize, utoipa::ToSchema)]
pub struct Health {
    status: &'static str,
    version: &'static str,
}

#[utoipa::path(get, path = "/api/health", responses((status = OK, body = Health)))]
async fn health() -> Json<Health> {
    Json(Health {
        status: "ok",
        version: VERSION,
    })
}

/// Every API route, declared once. Tests walk the description this builds.
pub fn api() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(health))
        .routes(routes!(auth::me))
        .routes(routes!(auth::sign_in))
        .routes(routes!(auth::sign_out))
        .routes(routes!(auth::sign_out_everywhere))
        .routes(routes!(auth::set_password))
        .routes(routes!(auth::choose_name))
        .routes(routes!(auth::set_look))
        .routes(routes!(auth::password_strength))
        .routes(routes!(totp::start))
        .routes(routes!(totp::confirm))
        .routes(routes!(totp::disable))
        .routes(routes!(passkeys::methods))
        .routes(routes!(passkeys::start))
        .routes(routes!(passkeys::finish))
        .routes(routes!(passkeys::remove))
        .routes(routes!(passkeys::sign_in_start))
        .routes(routes!(passkeys::sign_in_finish))
        .routes(routes!(devices::list, devices::remove))
        .routes(routes!(users::list, users::create))
        .routes(routes!(users::reset, users::remove))
        .routes(routes!(users::set_role))
        .routes(routes!(users::set_name))
        .routes(routes!(users::list_roles, users::create_role))
        .routes(routes!(users::update_role, users::remove_role))
        .routes(routes!(players::list))
        // One routes! per path: the news answer and a single story answer apart.
        .routes(routes!(news::home))
        .routes(routes!(news::story))
        .routes(routes!(news::list_feeds, news::add_feed))
        .routes(routes!(news::set_feed, news::remove_feed))
        // One routes! per path: the spoilers list and the moment-seen mark are paths of their own.
        .routes(routes!(spoilers::list))
        .routes(routes!(spoilers::seen))
        .routes(routes!(games::list))
        .routes(routes!(games::save, games::history))
        .routes(routes!(games::remove))
        // One routes! per path: the live games list and a single live game answer apart.
        .routes(routes!(games::list_live))
        .routes(routes!(
            games::put_live,
            games::get_live,
            games::remove_live
        ))
        // Ending a live game from the server answers its own path.
        .routes(routes!(games::end_live))
        // Watching a live game answers a path of its own, beside the host's read of the state.
        .routes(routes!(games::watch_live))
        // One handler per method per call: each route here answers alone.
        .routes(routes!(games::stats))
        .routes(routes!(games::deck_record))
        // One routes! per path: the games a seat waits on, and the answers to them, are paths of
        // their own beside /api/games itself.
        .routes(routes!(games::waiting))
        .routes(routes!(games::answer))
        .routes(routes!(settings::get_settings, settings::put_settings))
        .routes(routes!(backups::list_route))
        .routes(routes!(backups::change))
        .routes(routes!(backups::create))
        // One routes! per path: the restore answers its own path ahead of a single file's.
        .routes(routes!(backups::restore))
        .routes(routes!(backups::download))
        .routes(routes!(backups::remove))
        .routes(routes!(presets::list, presets::create))
        .routes(routes!(presets::update, presets::remove))
        .routes(routes!(prints::list, prints::create))
        .routes(routes!(prints::get, prints::update, prints::remove))
        .routes(routes!(prints::mark_printed, prints::unmark_printed))
        .routes(routes!(
            prints::queue_list,
            prints::queue_add,
            prints::queue_remove
        ))
        // One routes! per path: sending a print, and the answers to one received, are paths of
        // their own.
        .routes(routes!(received::recipients))
        .routes(routes!(received::send))
        .routes(routes!(received::list))
        .routes(routes!(received::accept))
        .routes(routes!(received::refuse))
        .routes(routes!(mpc::search))
        .routes(routes!(mpc::lists))
        .routes(routes!(mpc::batch))
        .routes(routes!(mpc::first_available))
        .routes(routes!(export::plan))
        .routes(routes!(export::exported))
        .routes(routes!(decks::list, decks::create))
        // One routes! per path, as above: the literal /api/decks/others answers ahead of
        // /api/decks/{id}, axum preferring the static segment.
        .routes(routes!(decks::others_list))
        .routes(routes!(decks::get, decks::update, decks::remove))
        .routes(routes!(decks::import))
        .routes(routes!(decks::compare))
        .routes(routes!(share::share))
        .routes(routes!(share::inspect))
        .routes(routes!(share::import))
        // One routes! per path, as above: the precons list and the making of one are paths of
        // their own.
        .routes(routes!(precons::list))
        .routes(routes!(precons::create))
        .routes(routes!(decks::tokens))
        .routes(routes!(decks::refresh))
        .routes(routes!(decks::needed_tokens))
        .routes(routes!(decks::update_card, decks::remove_card))
        .routes(routes!(decks::dismiss_miss))
        .routes(routes!(scryfall::search))
        .routes(routes!(scryfall::choices))
        .routes(routes!(decks::usage))
        .routes(routes!(combos::deck_combos))
        // The update notice is the admin's own: the newest release beside the server's version.
        .routes(routes!(update::latest))
}

pub fn app(state: AppState) -> axum::Router {
    let (router, description) = api().split_for_parts();
    let description: Arc<OpenApi> = Arc::new(description);
    router
        .route(
            "/api/openapi.json",
            get(move || async move { Json((*description).clone()) }),
        )
        .route("/img/news/{key}", get(news::picture))
        .route("/img/{kind}/{*rest}", get(images::serve))
        .fallback(web::serve)
        .layer(from_fn_with_state(state.clone(), gate))
        .layer(from_fn(csrf))
        .layer(DefaultBodyLimit::max(
            usize::try_from(BODY_CAP).unwrap_or(usize::MAX),
        ))
        .layer(from_fn(body_cap))
        .layer(from_fn(security_headers))
        .layer(from_fn_with_state(state.clone(), proxy::only))
        // The interface's files are gzipped for a browser that asks; the API's answers and the
        // images are not, and a file already compressed, such as a woff2 font, is not again.
        .layer(
            CompressionLayer::new().compress_when(
                DefaultPredicate::new()
                    .and(NotForContentType::const_new("font/"))
                    .and(
                        |_: StatusCode, _: Version, _: &HeaderMap, extensions: &Extensions| {
                            extensions.get::<web::InterfaceFile>().is_some()
                        },
                    ),
            ),
        )
        .with_state(state)
}

fn guarded(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/") || path.starts_with("/img/")
}

async fn security_headers(req: Request, next: Next) -> Response {
    let page = !guarded(req.uri().path());
    let https = auth::is_https(req.headers());
    let mut response = next.run(req).await;
    let h = response.headers_mut();
    h.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("same-origin"),
    );
    if page {
        h.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(
                // Inline styles are React's and the charts'; the upscaler compiles WebAssembly.
                "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; \
                 style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; \
                 connect-src 'self' blob:; worker-src 'self' blob:; \
                 frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
            ),
        );
    }
    // Once seen over https, the browser never asks this host over plain http again.
    if https {
        h.insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000"),
        );
    }
    response
}

/// Refuses a body over the cap, and a chunked body with no length, before reading either.
async fn body_cap(req: Request, next: Next) -> Response {
    let h = req.headers();
    let length = h
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let chunked = h.contains_key(header::TRANSFER_ENCODING);
    // The restore is the one path with a larger cap: a sealed backup file plus room for the
    // passphrase line.
    let cap = if backups::is_restore(req.method(), req.uri().path()) {
        backups::RESTORE_BODY_CAP
    } else {
        BODY_CAP
    };
    match length {
        Some(n) if n > cap => (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({ "error": "Too large" })),
        )
            .into_response(),
        None if chunked => (
            StatusCode::LENGTH_REQUIRED,
            Json(serde_json::json!({ "error": "Length required" })),
        )
            .into_response(),
        _ => next.run(req).await,
    }
}

/// Writes carry the app's header, which a cross-site form cannot send. There is no CORS.
async fn csrf(req: Request, next: Next) -> Response {
    let write = !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    if write && guarded(req.uri().path()) && !req.headers().contains_key(CSRF_HEADER) {
        return AppError::Forbidden("Missing request header").into_response();
    }
    next.run(req).await
}

/// Default deny: everything under `/api` and `/img` needs a session but the open list, so a new
/// route is covered without being listed.
async fn gate(State(state): State<AppState>, mut req: Request, next: Next) -> AppResult<Response> {
    let path = req.uri().path().to_owned();
    if !guarded(&path) || OPEN.iter().any(|(m, p)| m == req.method() && *p == path) {
        return Ok(next.run(req).await);
    }
    let (session, cookie) = auth::current_session(&state.db, req.headers())
        .await?
        .ok_or(AppError::Unauthorized)?;
    match session.hold {
        Hold::Password if !ONE_TIME_OK.contains(&path.as_str()) => {
            return Err(AppError::Forbidden("Set a password first"));
        }
        Hold::Totp if !TOTP_DUE_OK.contains(&path.as_str()) => {
            return Err(AppError::Forbidden("Set up two factor first"));
        }
        _ => {}
    }
    req.extensions_mut().insert(session);
    let mut response = next.run(req).await;
    if let Some(cookie) = cookie {
        response.headers_mut().append(header::SET_COOKIE, cookie);
    }
    Ok(response)
}
