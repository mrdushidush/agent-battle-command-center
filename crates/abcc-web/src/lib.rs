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

pub use live::{Live, Piece, Reading, Status};

use std::io;
use std::net::{Ipv4Addr, TcpListener};
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::Deserialize;
use tokio::sync::{Mutex, RwLock};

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
    /// Say something to the CTO about a task that is stuck. Empty: what went
    /// wrong, or try once more when no answer came.
    Talk {
        task: i64,
        text: String,
    },
    /// Yes to what the CTO wants to tell the crew. It goes on with that.
    Agree {
        task: i64,
    },
    /// Leave the talk. The task stays as it is.
    Leave {
        task: i64,
    },
    /// A task that is stuck is done all the same. The checks run over everything
    /// that was done for it, and it is won if they agree.
    Close {
        task: i64,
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
    /// Have the reviewer read this task's work and that of those it builds on,
    /// also if there was a review before.
    Review {
        task: i64,
    },
    /// Don't wait for the review of this mission.
    Skip {
        mission: i64,
    },
    /// Don't wait for QA, which reads this whole order.
    SkipWhole {
        mission: i64,
    },
    /// Who reads finished work from now on. Who there is, is the crew's business.
    Reviewer {
        setting: serde_json::Value,
    },
    /// How the work is checked from now on. Empty: what the repository says.
    Checks {
        line: String,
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

    /// How the work is checked.
    ///
    /// # Errors
    ///
    /// Why that is not known, as a sentence for the page.
    fn checks(&self) -> Result<serde_json::Value, String>;

    /// Who reads finished work, and who could.
    fn reviewer(&self) -> serde_json::Value;

    /// What would be lost from sight if the page turned to another repository, as
    /// a sentence for the page.
    fn is_busy(&self) -> Option<String>;
}

/// One repository: what the page shows, and who works there.
pub struct Place {
    /// What a page names its requests with. Two tabs can be about two
    /// repositories for a moment, and a click must not reach the wrong one.
    pub id: String,
    /// The repository, as the page's header names it.
    pub repo: String,
    pub path: String,
    pub log: PathBuf,
    pub live: Arc<Live>,
    pub crew: Arc<dyn Crew>,
}

/// The repositories that there are. The page is about one of them at a time.
pub trait Projects: Send + Sync {
    /// `at` is the one that is open.
    fn list(&self, at: &str) -> serde_json::Value;

    /// # Errors
    ///
    /// Why it can't be opened, as a sentence for the page.
    fn open(&self, path: &str) -> Result<Place, String>;

    /// # Errors
    ///
    /// Why it can't be made, as a sentence for the page.
    fn create(&self, folder: &str, name: &str, kind: &str) -> Result<Place, String>;

    /// The folders in this one, to find a project by looking. Empty is the top of
    /// the computer.
    ///
    /// # Errors
    ///
    /// Why it can't be looked into, as a sentence for the page.
    fn folders(&self, at: &str) -> Result<serde_json::Value, String>;
}

/// What a server needs to know.
pub struct Config {
    /// The repository to begin with.
    pub place: Place,
    pub projects: Arc<dyn Projects>,
    pub version: String,
    /// What a request has to carry. See [`key::load_or_create`].
    pub key: String,
}

pub(crate) struct Shared {
    /// An order is carried out while this is held for reading, so that the page
    /// never turns away from a run that is about to start.
    place: Arc<RwLock<Arc<Place>>>,
    /// Held by whoever opens another one. That can take a while.
    turning: Mutex<()>,
    projects: Arc<dyn Projects>,
    version: String,
    pub(crate) key: String,
    pub(crate) port: u16,
}

impl Shared {
    async fn place(&self) -> Arc<Place> {
        Arc::clone(&*self.place.read().await)
    }
}

/// The header in which a page names the repository it is about.
const PLACE: &str = "x-abcc-place";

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
    let app = router(Arc::new(Shared {
        place: Arc::new(RwLock::new(Arc::new(config.place))),
        turning: Mutex::new(()),
        projects: config.projects,
        version: config.version,
        key: config.key,
        port,
    }));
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
        .route("/api/events/{since}", get(events))
        .route("/api/order", post(order))
        .route("/api/models", get(models))
        .route("/api/checks", get(checks))
        .route("/api/reviewer", get(reviewer))
        .route("/api/result/{task}", get(result))
        .route_layer(middleware::from_fn_with_state(
            Arc::clone(&shared),
            same_place,
        ))
        .route("/api/about", get(about))
        .route("/api/projects", get(projects).post(turn))
        .route("/api/folders", post(folders))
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

/// A page that is about another repository than the one that is open now.
async fn same_place(
    State(shared): State<Arc<Shared>>,
    request: Request,
    next: middleware::Next,
) -> Response {
    match elsewhere(request.headers(), &*shared.place().await) {
        Some(gone) => gone,
        None => next.run(request).await,
    }
}

fn elsewhere(headers: &HeaderMap, place: &Place) -> Option<Response> {
    let named = headers.get(PLACE)?;
    (named.as_bytes() != place.id.as_bytes())
        .then(|| (StatusCode::GONE, "Another project is open now.").into_response())
}

async fn projects(State(shared): State<Arc<Shared>>) -> Response {
    let projects = Arc::clone(&shared.projects);
    let at = shared.place().await.path.clone();
    match tokio::task::spawn_blocking(move || projects.list(&at)).await {
        Ok(list) => json(&list),
        Err(e) => trouble(&e.to_string()),
    }
}

/// A question, and not in the address: that one is kept in too many places.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct At {
    path: String,
}

async fn folders(State(shared): State<Arc<Shared>>, body: Bytes) -> Response {
    let At { path } = match serde_json::from_slice(&body) {
        Ok(at) => at,
        Err(e) => return (StatusCode::BAD_REQUEST, format!("not a folder: {e}")).into_response(),
    };
    let projects = Arc::clone(&shared.projects);
    match tokio::task::spawn_blocking(move || projects.folders(&path)).await {
        Ok(Ok(list)) => json(&list),
        Ok(Err(why)) => (StatusCode::CONFLICT, why).into_response(),
        Err(e) => trouble(&e.to_string()),
    }
}

/// Turn the page to another repository.
#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
enum Turn {
    Open {
        path: String,
    },
    New {
        folder: String,
        name: String,
        kind: String,
    },
}

async fn turn(State(shared): State<Arc<Shared>>, headers: HeaderMap, body: Bytes) -> Response {
    let turn: Turn = match serde_json::from_slice(&body) {
        Ok(turn) => turn,
        Err(e) => return (StatusCode::BAD_REQUEST, format!("not a project: {e}")).into_response(),
    };
    let _one = shared.turning.lock().await;
    let now = shared.place().await;
    // A page that is behind would turn another one away from what it shows.
    if let Some(gone) = elsewhere(&headers, &now) {
        return gone;
    }
    if let Some(busy) = now.crew.is_busy() {
        return (StatusCode::CONFLICT, busy).into_response();
    }
    let projects = Arc::clone(&shared.projects);
    let opened = tokio::task::spawn_blocking(move || match turn {
        Turn::Open { path } => projects.open(&path),
        Turn::New { folder, name, kind } => projects.create(&folder, &name, &kind),
    });
    let next = match opened.await {
        Ok(Ok(next)) => next,
        Ok(Err(why)) => return (StatusCode::CONFLICT, why).into_response(),
        Err(e) => return trouble(&e.to_string()),
    };
    let mut place = shared.place.write().await;
    // Started in the meantime.
    if let Some(busy) = place.crew.is_busy() {
        return (StatusCode::CONFLICT, busy).into_response();
    }
    *place = Arc::new(next);
    StatusCode::NO_CONTENT.into_response()
}

async fn about(State(shared): State<Arc<Shared>>) -> Response {
    let place = shared.place().await;
    let head = match Store::open(&place.log).and_then(|store| store.head()) {
        Ok(head) => head.get(),
        Err(e) => return trouble(&e.to_string()),
    };
    json(&serde_json::json!({
        "place": place.id,
        "repo": place.repo,
        "path": place.path,
        "version": shared.version,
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
    let place = shared.place().await;
    match Store::open(&place.log) {
        Ok(store) => stream::follow(store, Seq::new(since.max(0)), Arc::clone(&place.live)),
        Err(e) => trouble(&e.to_string()),
    }
}

async fn order(State(shared): State<Arc<Shared>>, headers: HeaderMap, body: Bytes) -> Response {
    let order: Order = match serde_json::from_slice(&body) {
        Ok(order) => order,
        Err(e) => return (StatusCode::BAD_REQUEST, format!("not an order: {e}")).into_response(),
    };
    // It opens files and may wait for another writer, so not on the thread that
    // every open page is served from.
    let place = Arc::clone(&shared.place).read_owned().await;
    // Once more, now that nobody can turn the page: the numbers in an order mean
    // other tasks in another repository.
    if let Some(gone) = elsewhere(&headers, &place) {
        return gone;
    }
    match tokio::task::spawn_blocking(move || place.crew.order(order)).await {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(why)) => (StatusCode::CONFLICT, why).into_response(),
        Err(e) => trouble(&e.to_string()),
    }
}

async fn checks(State(shared): State<Arc<Shared>>) -> Response {
    asked(&shared, |crew| crew.checks()).await
}

async fn reviewer(State(shared): State<Arc<Shared>>) -> Response {
    asked(&shared, |crew| Ok(crew.reviewer())).await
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
    let crew = Arc::clone(&shared.place().await.crew);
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
