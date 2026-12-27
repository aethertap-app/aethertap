//! The interface's files: what is missing under assets/ answers 404, the interface's files are
//! gzipped for a browser that asks, a file already compressed is not gzipped again, and the
//! models are kept like the assets.

use std::fs;
use std::net::SocketAddr;
use std::path::Path;

use aethertap::{AppState, http};
use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Request, StatusCode, header};
use tempfile::TempDir;
use tower::ServiceExt;

struct Instance {
    _dir: TempDir,
    state: AppState,
}

impl Instance {
    /// A fresh install; the interface's files need no session.
    async fn new() -> Self {
        let dir = TempDir::new().unwrap();
        let state = aethertap::start(dir.path()).await.unwrap();
        Self { _dir: dir, state }
    }
    fn router(&self) -> Router {
        http::app(self.state.clone())
            .layer(MockConnectInfo(SocketAddr::from(([10, 0, 0, 9], 4000))))
    }
    async fn send(&self, req: Request<Body>) -> axum::response::Response {
        self.router().oneshot(req).await.unwrap()
    }
}

fn get(path: &str) -> Request<Body> {
    Request::builder().uri(path).body(Body::empty()).unwrap()
}

/// The same ask, with a browser that takes gzip.
fn get_gzip(path: &str) -> Request<Body> {
    Request::builder()
        .uri(path)
        .header(header::ACCEPT_ENCODING, "gzip")
        .body(Body::empty())
        .unwrap()
}

fn encoding_of(res: &axum::response::Response) -> Option<String> {
    res.headers()
        .get(header::CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
}

fn cache_of(res: &axum::response::Response) -> Option<String> {
    res.headers()
        .get(header::CACHE_CONTROL)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
}

/// The name of the first file of that kind under assets/, as the build left it.
fn first_asset(ending: &str) -> String {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../web/dist/assets");
    fs::read_dir(dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .find(|n| n.ends_with(ending))
        .expect("an asset of that kind in web/dist")
}

#[tokio::test]
async fn what_is_missing_under_assets_answers_not_found() {
    let instance = Instance::new().await;
    // An old tab asks for a file the update took away; the start page in its place would break
    // the export with a confusing error.
    let res = instance.send(get("/assets/gone-after-the-update.js")).await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    // Any other address is still a page of the interface, which routes itself.
    let res = instance.send(get("/prints/3")).await;
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn the_interfaces_files_are_gzipped_for_a_browser_that_asks() {
    let instance = Instance::new().await;
    // The start page.
    let res = instance.send(get_gzip("/")).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(encoding_of(&res).as_deref(), Some("gzip"));
    // A script of the interface, by its real name.
    let script = first_asset(".js");
    let res = instance.send(get_gzip(&format!("/assets/{script}"))).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(encoding_of(&res).as_deref(), Some("gzip"));
    // Without the ask, the file goes as it is.
    let res = instance.send(get(&format!("/assets/{script}"))).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(encoding_of(&res), None);
}

#[tokio::test]
async fn a_file_already_compressed_is_not_compressed_again() {
    let instance = Instance::new().await;
    // A woff2 font and a png picture are compressed already.
    let font = first_asset(".woff2");
    let res = instance.send(get_gzip(&format!("/assets/{font}"))).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(encoding_of(&res), None);
    let res = instance.send(get_gzip("/png/icon-256.png")).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(encoding_of(&res), None);
}

#[tokio::test]
async fn the_api_is_never_compressed() {
    let instance = Instance::new().await;
    let res = instance.send(get_gzip("/api/health")).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(encoding_of(&res), None);
}

#[tokio::test]
async fn the_models_are_kept_like_the_assets() {
    let instance = Instance::new().await;
    // The model's file name carries its version, so it is kept like an asset.
    let res = instance
        .send(get("/models/realesr-general-x4v3.onnx"))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        cache_of(&res).as_deref(),
        Some("public, max-age=31536000, immutable")
    );
    let script = first_asset(".js");
    let res = instance.send(get(&format!("/assets/{script}"))).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        cache_of(&res).as_deref(),
        Some("public, max-age=31536000, immutable")
    );
    // A page is not kept: it must ask again after an update.
    let res = instance.send(get("/")).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(cache_of(&res).as_deref(), Some("no-cache"));
}
