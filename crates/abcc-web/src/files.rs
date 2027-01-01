//! The files the server hands out: the built screen, and the plain event list
//! at `/log`, which is also the first page of a program built without a screen.

use axum::http::{StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};

include!(concat!(env!("OUT_DIR"), "/built.rs"));

static LOG: &[(&str, &[u8])] = &[
    ("/log.html", include_bytes!("../assets/log.html")),
    ("/log.css", include_bytes!("../assets/log.css")),
    ("/log.js", include_bytes!("../assets/log.js")),
];

pub(crate) async fn file(uri: Uri) -> Response {
    let name = match uri.path() {
        "/" if BUILT.is_empty() => "/log.html",
        "/" => "/index.html",
        "/log" => "/log.html",
        other => other,
    };
    let found = BUILT.iter().chain(LOG).find(|(have, _)| *have == name);
    match found {
        Some((_, bytes)) => ([(header::CONTENT_TYPE, kind(name))], *bytes).into_response(),
        None => (StatusCode::NOT_FOUND, "no such file").into_response(),
    }
}

fn kind(name: &str) -> &'static str {
    match name.rsplit_once('.').map(|(_, end)| end) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("png") => "image/png",
        Some("woff2") => "font/woff2",
        Some("mp3") => "audio/mpeg",
        _ => "application/octet-stream",
    }
}
