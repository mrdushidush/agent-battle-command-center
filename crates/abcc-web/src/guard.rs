//! Who may talk to the server.
//!
//! The loopback address keeps other machines out and nothing else. A web page
//! from anywhere, open in the same browser, can send requests to `127.0.0.1`
//! too, and with DNS rebinding it can even read the answers. So:
//!
//! * [`origin`] answers only requests addressed to this server by its own name,
//!   which is what rebinding cannot fake, and none that another page sent;
//! * [`key`] asks every request for data for a secret that only the link in the
//!   terminal carries. It travels in a header and not in a cookie: a browser
//!   sends a cookie to **every** port of `127.0.0.1`, so a development server
//!   that a job started would receive it.

use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::Shared;

/// The page may load its own files and talk to its own server, nothing else.
const POLICY: &str = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' \
                      'unsafe-inline'; worker-src 'self' blob:; object-src 'none'; \
                      base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

pub(crate) async fn origin(
    State(shared): State<Arc<Shared>>,
    request: Request,
    next: Next,
) -> Response {
    if !is_ours(request.headers(), shared.port) {
        return (StatusCode::FORBIDDEN, "not a request to this server").into_response();
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    for (name, value) in [
        (header::CONTENT_SECURITY_POLICY, POLICY),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::CACHE_CONTROL, "no-store"),
    ] {
        set(headers, name, value);
    }
    response
}

fn set(headers: &mut HeaderMap, name: HeaderName, value: &'static str) {
    headers.insert(name, HeaderValue::from_static(value));
}

fn is_ours(headers: &HeaderMap, port: u16) -> bool {
    let names = [format!("127.0.0.1:{port}"), format!("localhost:{port}")];
    let host_is_ours = headers
        .get(header::HOST)
        .is_some_and(|host| names.iter().any(|n| host.as_bytes() == n.as_bytes()));
    // A browser names the page a request comes from; a program names none.
    let page_is_ours = headers.get(header::ORIGIN).is_none_or(|page| {
        names
            .iter()
            .any(|n| page.as_bytes() == format!("http://{n}").as_bytes())
    });
    host_is_ours && page_is_ours
}

pub(crate) async fn key(
    State(shared): State<Arc<Shared>>,
    request: Request,
    next: Next,
) -> Response {
    let given = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.as_bytes().strip_prefix(b"Bearer "));
    if !given.is_some_and(|given| same(given, shared.config.key.as_bytes())) {
        return (
            StatusCode::UNAUTHORIZED,
            "open the link that `abcc serve` printed",
        )
            .into_response();
    }
    next.run(request).await
}

/// Compares without stopping at the first difference, so that the time an
/// answer takes says nothing about how much of a guess was right.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |diff, (x, y)| diff | (x ^ y)) == 0
}
