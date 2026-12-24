#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(bridge::plugin())
        .register_asynchronous_uri_scheme_protocol("aethertap", bridge::protocol)
        .setup(|app| {
            bridge::window(app.handle())
                .inspect_err(|error| bridge::say(&format!("window: {error}")))?;
            Ok(())
        });
    if let Err(error) = builder.run(tauri::generate_context!()) {
        #[cfg(target_os = "android")]
        bridge::say(&format!("the app did not start: {error}"));
        panic!("the app did not start: {error}");
    }
}

#[cfg(target_os = "android")]
mod bridge {
    use std::path::{Path, PathBuf};
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Url, Wry};

    /// What the Kotlin `read` answers: the status, the type, the file to answer from (`""` for an
    /// empty body), the server's Content-Security-Policy or `""`, and whether the file is one of ours
    /// to delete after answering (`once`).
    #[derive(serde::Deserialize)]
    struct ReadAnswer {
        status: u16,
        #[serde(rename = "type", default)]
        mime: String,
        #[serde(default)]
        file: String,
        #[serde(default)]
        csp: String,
        #[serde(default)]
        once: bool,
    }

    pub(crate) fn plugin() -> TauriPlugin<Wry> {
        Builder::new("bridge")
            .setup(|app, api| {
                let handle = api
                    .register_android_plugin("app.aethertap", "Bridge")
                    .inspect_err(|error| say(&format!("plugin: {error}")))?;
                app.manage(handle);
                Ok(())
            })
            .build()
    }

    /// The one window, made once the plugin is there to answer its reads.
    pub(crate) fn window(app: &AppHandle<Wry>) -> tauri::Result<()> {
        let url: Url = "aethertap://localhost/"
            .parse()
            .map_err(tauri::Error::InvalidUrl)?;
        tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::CustomProtocol(url))
            .on_navigation(navigation(app.clone()))
            .build()?;
        Ok(())
    }

    unsafe extern "C" {
        fn __android_log_write(
            priority: i32,
            tag: *const std::ffi::c_char,
            text: *const std::ffi::c_char,
        ) -> i32;
    }

    /// A line in Android's log, where Rust's own output does not go. Never a secret or a body.
    pub(crate) fn say(text: &str) {
        let Ok(line) = std::ffi::CString::new(text.replace('\0', " ")) else {
            return;
        };
        // 6 is an error line; the tag is a constant ending in a nul.
        // SAFETY: both pointers are valid nul-terminated strings for the length of the call.
        unsafe {
            __android_log_write(6, c"Aethertap".as_ptr(), line.as_ptr());
        }
    }

    /// The app's own host goes on; any other http or https address goes to the plugin's `open` and
    /// the navigation is refused.
    fn navigation(app: AppHandle<Wry>) -> impl Fn(&Url) -> bool + Send + 'static {
        move |url: &Url| {
            let own = match url.scheme() {
                "http" => url.host_str() == Some("aethertap.localhost"),
                "aethertap" => url.host_str() == Some("localhost"),
                _ => false,
            };
            if own {
                return true;
            }
            if url.scheme() == "http" || url.scheme() == "https" {
                let target = app.clone();
                let address = url.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(bridge) = target.try_state::<PluginHandle<Wry>>() {
                        let payload = serde_json::json!({ "url": address.as_str() });
                        if let Err(error) = bridge
                            .run_mobile_plugin_async::<serde_json::Value>("open", payload)
                            .await
                        {
                            say(&format!("open {address}: {error}"));
                        }
                    }
                });
            }
            false
        }
    }

    pub(crate) fn protocol(
        ctx: tauri::UriSchemeContext<'_, Wry>,
        request: tauri::http::Request<Vec<u8>>,
        responder: tauri::UriSchemeResponder,
    ) {
        let method = request.method().clone();
        let uri = request.uri().clone();
        let app = ctx.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            responder.respond(answer(&app, method, uri).await);
        });
    }

    async fn answer(
        app: &AppHandle<Wry>,
        method: tauri::http::Method,
        uri: tauri::http::Uri,
    ) -> tauri::http::Response<Vec<u8>> {
        if method != tauri::http::Method::GET && method != tauri::http::Method::HEAD {
            return failed(tauri::http::StatusCode::METHOD_NOT_ALLOWED.as_u16());
        }
        let path = match uri.query() {
            Some(query) => format!("{}?{query}", uri.path()),
            None => uri.path().to_string(),
        };
        let Some(bridge) = app.try_state::<PluginHandle<Wry>>() else {
            return failure();
        };
        let answer = match bridge
            .run_mobile_plugin_async::<ReadAnswer>("read", serde_json::json!({ "path": path }))
            .await
        {
            Ok(answer) => answer,
            Err(error) => {
                say(&format!("read {path}: {error}"));
                return failure();
            }
        };
        let body = if answer.file.is_empty() {
            Vec::new()
        } else {
            let file = PathBuf::from(&answer.file);
            // Read first: the file is gone once removed.
            let bytes = std::fs::read(&file);
            if answer.once
                && in_read_folder(app, &file)
                && let Err(error) = std::fs::remove_file(&file)
            {
                say(&format!("removing {}: {error}", file.display()));
            }
            match bytes {
                Ok(bytes) => bytes,
                Err(error) => {
                    say(&format!("reading {}: {error}", file.display()));
                    return failure();
                }
            }
        };
        reply(answer.status, &answer.mime, &answer.csp, body).unwrap_or_else(failure)
    }

    /// Only a file of the read folder is ours to delete, and only when `once` says so.
    fn in_read_folder(app: &AppHandle<Wry>, file: &Path) -> bool {
        app.path()
            .app_cache_dir()
            .map(|cache| {
                file.parent()
                    .is_some_and(|parent| parent.starts_with(cache.join("read")))
            })
            .unwrap_or(false)
    }

    fn reply(
        status: u16,
        mime: &str,
        csp: &str,
        body: Vec<u8>,
    ) -> Option<tauri::http::Response<Vec<u8>>> {
        let mut response = tauri::http::Response::builder()
            .status(status)
            .body(body)
            .ok()?;
        if !mime.is_empty() {
            response.headers_mut().insert(
                tauri::http::header::CONTENT_TYPE,
                tauri::http::HeaderValue::from_str(mime).ok()?,
            );
        }
        if !csp.is_empty() {
            response.headers_mut().insert(
                tauri::http::header::CONTENT_SECURITY_POLICY,
                tauri::http::HeaderValue::from_str(csp).ok()?,
            );
        }
        Some(response)
    }

    /// Any failure is 599 with an empty body.
    fn failure() -> tauri::http::Response<Vec<u8>> {
        failed(599)
    }

    fn failed(status: u16) -> tauri::http::Response<Vec<u8>> {
        match tauri::http::Response::builder()
            .status(status)
            .body(Vec::new())
        {
            Ok(response) => response,
            Err(_) => tauri::http::Response::new(Vec::new()),
        }
    }
}
