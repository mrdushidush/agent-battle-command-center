//! One page following the log, as server-sent events.
//!
//! ```text
//! id: 41                      one event of the log, `id` is its `seq`
//! data: {"seq":41,"at_ms":…,"event":{"kind":"task_created",…}}
//!
//! event: live                 everything before this had already happened
//! data: 41
//!
//! event: status               whether this server has a run going, and what went
//! data: {"running":true,…}    wrong with the last one
//!
//! event: turn                 the model starts on something new
//! data: 7
//!
//! event: said                 what it is writing, piece by piece
//! data: [{"kind":"thinking","text":"…"}]
//! ```
//!
//! The last three are not on the log: they are only true now. In one block they
//! come before the events, so a command's text is there when its start arrives.
//!
//! The `live` mark is what lets a page tell history from news: it can build up
//! the past at once, and play a sound only for what happens from here on.

use std::fmt::Write as _;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::thread;
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use futures_core::Stream;
use tokio::sync::mpsc;

use abcc_core::seq::Seq;
use abcc_store::Store;

use crate::live::{Live, Seen};

/// Events per read. The whole page goes out in one piece.
const PAGE: usize = 256;
/// How long a finished read waits before it looks again. Short enough to feel
/// immediate, and each look is one indexed query.
const LOOK_AGAIN: Duration = Duration::from_millis(100);
/// A comment now and then keeps the connection from looking dead.
const HEARTBEAT: Duration = Duration::from_secs(10);
/// Pages that may wait for a slow browser before the reader waits too.
const IN_HAND: usize = 4;

struct Pages(mpsc::Receiver<Bytes>);

impl Stream for Pages {
    type Item = Result<Bytes, std::convert::Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.0.poll_recv(cx).map(|page| page.map(Ok))
    }
}

/// Everything after `since`, and then everything that comes.
pub(crate) fn follow(store: Store, since: Seq, now: Arc<Live>) -> Response {
    let (send, receive) = mpsc::channel(IN_HAND);
    thread::spawn(move || read(&store, since, &now, &send));
    (
        [(header::CONTENT_TYPE, "text/event-stream")],
        Body::from_stream(Pages(receive)),
    )
        .into_response()
}

/// Runs until the page is closed, which it notices by its own channel.
fn read(store: &Store, mut at: Seq, now: &Live, send: &mpsc::Sender<Bytes>) {
    let mut live = false;
    let mut seen = Seen::default();
    let mut last = Instant::now();
    while !send.is_closed() {
        let mut text = now.news(&mut seen);
        let page = match store.read_from(at, PAGE) {
            Ok(page) => page,
            Err(e) => {
                // Said, and then ended: a page that reconnects gets the error as
                // a status, and one that shows a quiet board would be lying.
                let detail = serde_json::Value::from(e.to_string());
                let _ = send.blocking_send(format!("event: trouble\ndata: {detail}\n\n").into());
                return;
            }
        };
        for logged in &page {
            // An event came out of the log as JSON, so it goes back into it.
            let Ok(json) = serde_json::to_string(logged) else {
                continue;
            };
            let _ = write!(text, "id: {}\ndata: {json}\n\n", logged.seq);
            at = logged.seq;
        }
        if !live && page.len() < PAGE {
            live = true;
            let _ = write!(text, "event: live\ndata: {at}\n\n");
        }
        if text.is_empty() && last.elapsed() >= HEARTBEAT {
            text.push_str(":\n\n");
        }
        if !text.is_empty() {
            if send.blocking_send(text.into()).is_err() {
                return;
            }
            last = Instant::now();
        }
        if page.len() < PAGE {
            thread::sleep(LOOK_AGAIN);
        }
    }
}
