//! The web edge: the event log as a live stream, for a browser on this machine.
//!
//! The browser gets what every other reader gets: the log, from any position,
//! in order. A page that was closed for an hour asks for everything after the
//! last `seq` it saw and is up to date again; a page that is opened for the
//! first time asks from the origin. There is no second source of truth and no
//! "current state" message that could disagree with the log.
//!
//! Three rules:
//!
//! 1. **This crate reads, and passes orders on.** It holds no provider and moves
//!    no task: a button goes to the [`Crew`] that the program put behind it.
//! 2. **Only this machine, and only with the key.** The server listens on the
//!    loopback address. That alone does not keep other web pages out: any site
//!    open in the same browser can send requests to `127.0.0.1`. See [`guard`].
//! 3. **The async runtime stays in here.** The rest of the workspace is plain
//!    threads (ADR-0006). [`serve`] blocks like any other function, and each
//!    open page is followed by one thread that reads its own connection.

mod files;
mod guard;
pub mod key;
mod live;
mod stream;

pub use live::{Live, Piece, Status};

use std::io;
use std::net::{Ipv4Addr, TcpListener};
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::Deserialize;

use abcc_core::seq::Seq;
use abcc_store::Store;

/// The port `abcc serve` takes when none is asked for.
pub const DEFAULT_PORT: u16 = 4620;

/// One button on the page.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "order", rename_all = "snake_case", deny_unknown_fields)]
pub enum Order {
    /// Work through the board.
    Start,
    /// Finish this step, keep the work, and start nothing else.
    Pause {
        task: i64,
    },
    Continue {
        task: i64,
    },
    /// End the task now. What it did so far is not used, also if it passed.
    Stop {
        task: i64,
    },
    /// Stop, and go on with these words added to the task. Finished work that
    /// nobody accepted yet is sent back this way.
    Redirect {
        task: i64,
        prompt: String,
    },
    /// Whether a command may run. `asked` is the number of the question.
    Answer {
        asked: i64,
        allowed: bool,
    },
    /// The operator read this attempt's work and wants it as a commit.
    /// `unchecked`: although not every check passed.
    Accept {
        task: i64,
        attempt: i64,
        #[serde(default)]
        unchecked: bool,
    },
    /// Order the same once more, from what is in the repository now. The new task
    /// takes the place of this one.
    Again {
        task: i64,
    },
    /// Throw away the work of a task and of those it builds on that nobody has
    /// accepted, and what was to come after it.
    Discard {
        task: i64,
    },
    /// Something the operator wants done. With `plan` the CTO makes tasks of it
    /// first and the operator agrees to them; without it is one task, now.
    Give {
        text: String,
        plan: bool,
    },
    /// Answers to the CTO, or what should be different in its plan. Empty after a
    /// plan that failed: try again.
    Reply {
        mission: i64,
        text: String,
    },
    /// Yes to the plan. `without`: the places of tasks in it that are left out.
    Begin {
        mission: i64,
        #[serde(default)]
        without: Vec<usize>,
    },
    /// No plan: the whole order as one task.
    Whole {
        mission: i64,
    },
    /// The order is not wanted any more.
    Drop {
        mission: i64,
    },
    /// Load this model as the only one.
    Load {
        model: String,
    },
    /// Empty the model server's memory.
    Unload,
    /// Keep these settings for a model. What they mean is the crew's business.
    Settings {
        model: String,
        settings: serde_json::Value,
    },
}

/// Who carries the orders out.
pub trait Crew: Send + Sync {
    /// # Errors
    ///
    /// Why it can't be done, as a sentence for the page.
    fn order(&self, order: Order) -> Result<(), String>;

    /// What a task's last attempt changed, and what the checks said of it.
    ///
    /// # Errors
    ///
    /// Why there is nothing to show, as a sentence for the page.
    fn result(&self, task: i64) -> Result<serde_json::Value, String>;

    /// The models that there are, which one is loaded, and their settings.
    ///
    /// # Errors
    ///
    /// Why they can't be listed, as a sentence for the page.
    fn models(&self) -> Result<serde_json::Value, String>;
}

/// What a server needs to know.
#[derive(Clone)]
pub struct Config {
    /// The event log of the repository this server shows.
    pub log: PathBuf,
    /// The repository, as the page's header names it.
    pub repo: String,
    pub version: String,
    /// What a request has to carry. See [`key::load_or_create`].
    pub key: String,
    pub live: Arc<Live>,
    pub crew: Arc<dyn Crew>,
}

pub(crate) struct Shared {
    pub(crate) config: Config,
    pub(crate) port: u16,
}

/// Take a port on the loopback address. `0` takes any free one.
///
/// # Errors
///
/// Fails if the port is in use.
pub fn bind(port: u16) -> io::Result<TcpListener> {
    TcpListener::bind((Ipv4Addr::LOCALHOST, port))
}

/// The address to open, with the key in the part a browser never sends.
///
/// Everything after `#` stays inside the page: it reaches no server, no log and
/// no `Referer` header.
#[must_use]
pub fn link(port: u16, key: &str) -> String {
    format!("http://127.0.0.1:{port}/#key={key}")
}

/// Answer requests until the process ends.
///
/// # Errors
///
/// Fails if the listener cannot be used or the runtime cannot start.
pub fn serve(listener: TcpListener, config: Config) -> io::Result<()> {
    let port = listener.local_addr()?.port();
    listener.set_nonblocking(true)?;
    let app = router(Arc::new(Shared { config, port }));
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async move {
            let listener = tokio::net::TcpListener::from_std(listener)?;
            axum::serve(listener, app).await
        })
}

fn router(shared: Arc<Shared>) -> Router {
    let api = Router::new()
        .route("/api/about", get(about))
        .route("/api/events/{since}", get(events))
        .route("/api/order", post(order))
        .route("/api/models", get(models))
        .route("/api/result/{task}", get(result))
        .route_layer(middleware::from_fn_with_state(
            Arc::clone(&shared),
            guard::key,
        ));
    Router::new()
        .merge(api)
        .fallback(files::file)
        .layer(middleware::from_fn_with_state(
            Arc::clone(&shared),
            guard::origin,
        ))
        .with_state(shared)
}

async fn about(State(shared): State<Arc<Shared>>) -> Response {
    let config = &shared.config;
    let head = match Store::open(&config.log).and_then(|store| store.head()) {
        Ok(head) => head.get(),
        Err(e) => return trouble(&e.to_string()),
    };
    json(&serde_json::json!({
        "repo": config.repo,
        "version": config.version,
        "head": head,
    }))
}

fn json(body: &serde_json::Value) -> Response {
    (
        [(header::CONTENT_TYPE, "application/json")],
        body.to_string(),
    )
        .into_response()
}

async fn events(State(shared): State<Arc<Shared>>, Path(since): Path<i64>) -> Response {
    // Opened here, so that a log that cannot be read is an error the page gets
    // as a status, and not a stream that ends for no visible reason.
    match Store::open(&shared.config.log) {
        Ok(store) => stream::follow(
            store,
            Seq::new(since.max(0)),
            Arc::clone(&shared.config.live),
        ),
        Err(e) => trouble(&e.to_string()),
    }
}

async fn order(State(shared): State<Arc<Shared>>, body: Bytes) -> Response {
    let order: Order = match serde_json::from_slice(&body) {
        Ok(order) => order,
        Err(e) => return (StatusCode::BAD_REQUEST, format!("not an order: {e}")).into_response(),
    };
    // It opens files and may wait for another writer, so not on the thread that
    // every open page is served from.
    let crew = Arc::clone(&shared.config.crew);
    match tokio::task::spawn_blocking(move || crew.order(order)).await {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(why)) => (StatusCode::CONFLICT, why).into_response(),
        Err(e) => trouble(&e.to_string()),
    }
}

async fn models(State(shared): State<Arc<Shared>>) -> Response {
    asked(&shared, |crew| crew.models()).await
}

async fn result(State(shared): State<Arc<Shared>>, Path(task): Path<i64>) -> Response {
    asked(&shared, move |crew| crew.result(task)).await
}

async fn asked(
    shared: &Shared,
    what: impl FnOnce(&dyn Crew) -> Result<serde_json::Value, String> + Send + 'static,
) -> Response {
    let crew = Arc::clone(&shared.config.crew);
    match tokio::task::spawn_blocking(move || what(crew.as_ref())).await {
        Ok(Ok(answer)) => json(&answer),
        Ok(Err(why)) => (StatusCode::CONFLICT, why).into_response(),
        Err(e) => trouble(&e.to_string()),
    }
}

fn trouble(detail: &str) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        format!("the log could not be read: {detail}"),
    )
        .into_response()
}
