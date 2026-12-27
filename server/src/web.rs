//! The built interface, inside the binary, so one file is all there is to ship.

use std::borrow::Cow;

use axum::http::{HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use rust_embed::Embed;

use crate::error::AppError;

#[derive(Embed)]
#[folder = "../web/dist"]
struct Assets;

/// Marks a response that carries a file of the interface, so the compression layer gzips the
/// interface's files alone and leaves the API's answers and the images alone.
#[derive(Clone, Copy)]
pub struct InterfaceFile;

pub async fn serve(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path == "api" || path.starts_with("api/") || path.starts_with("img/") {
        return AppError::NotFound.into_response();
    }
    if let Some(file) = Assets::get(path).filter(|_| !path.is_empty()) {
        let mime = mime_guess::from_path(path).first_or_octet_stream();
        // Vite names everything under assets/ by its content, so it never changes. The models'
        // file names carry the model's version, so they are kept like them.
        let cache = if path.starts_with("assets/") || path.starts_with("models/") {
            "public, max-age=31536000, immutable"
        } else {
            "no-cache"
        };
        return file_response(file.data, mime.as_ref(), cache);
    }
    // A file under assets/ that is gone answers 404: an open tab asks for a name the update took
    // away, and the start page in its place would break the export with a confusing error.
    if path.starts_with("assets/") {
        return AppError::NotFound.into_response();
    }
    // Any other address is a page of the interface; it routes itself.
    match Assets::get("index.html") {
        Some(index) => file_response(index.data, "text/html; charset=utf-8", "no-cache"),
        None => (StatusCode::NOT_FOUND, "Interface not built").into_response(),
    }
}

fn file_response(body: Cow<'static, [u8]>, mime: &str, cache: &'static str) -> Response {
    let mut response = body.into_response();
    let h = response.headers_mut();
    if let Ok(v) = HeaderValue::from_str(mime) {
        h.insert(header::CONTENT_TYPE, v);
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    // These are the interface's files, which the compression layer gzips for a browser that asks.
    response.extensions_mut().insert(InterfaceFile);
    response
}
