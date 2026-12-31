//! The run that `abcc serve` flies itself, and the page's buttons.
//!
//! A verb reaches a running attempt through memory, so the buttons only work on
//! a run of this process. One started in a terminal is shown and not steered.

use std::io;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;

use abcc_core::event::{Control, Event};
use abcc_core::seq::{CheckpointId, Seq, TaskId};
use abcc_core::task::{Command, TaskState};
use abcc_engine::control::InFlight;
use abcc_fleet::StandDown;
use abcc_store::Store;
use abcc_web::{Crew, Live, Order, Status};

use crate::ask::Questions;
use crate::confirm::{self, Listing};
use crate::desk::{Delivered, FleetDesk};
use crate::fleet::{self, Edge};
use crate::lock::FleetLock;
use crate::{AppError, Invocation, cli, ops};

pub(crate) struct Runner(Arc<Inner>);

struct Inner {
    at: Invocation,
    args: cli::Run,
    in_flight: InFlight,
    stand_down: StandDown,
    questions: Arc<Questions>,
    live: Arc<Live>,
    /// Opened once, before any run, like every other console's.
    desk: Mutex<FleetDesk>,
    now: Mutex<Now>,
}

#[derive(Default)]
struct Now {
    running: bool,
    /// Start was pressed while a run was coming down, so it goes on after it.
    again: bool,
}

impl Runner {
    pub(crate) fn new(
        at: &Invocation,
        args: &cli::Run,
        live: Arc<Live>,
    ) -> Result<Runner, AppError> {
        let log = ops::ground(at)?.home.log();
        let in_flight = InFlight::default();
        let stand_down = StandDown::default();
        Ok(Runner(Arc::new(Inner {
            at: at.clone(),
            args: args.clone(),
            questions: Arc::new(Questions::new(
                Store::open(&log)?,
                in_flight.clone(),
                ops::secrets(),
            )),
            desk: Mutex::new(FleetDesk::open(
                &log,
                in_flight.clone(),
                stand_down.clone(),
            )?),
            in_flight,
            stand_down,
            live,
            now: Mutex::default(),
        })))
    }

    fn start(&self) -> Result<(), AppError> {
        let inner = &self.0;
        let mut now = locked(&inner.now);
        if now.running {
            now.again = true;
            return Ok(());
        }
        let ground = ops::ground(&inner.at)?;
        let lock = FleetLock::take(&ground.home)?;
        now.running = true;
        now.again = false;
        inner.live.status(Status {
            running: true,
            trouble: None,
        });
        let mut over = Over {
            inner: Arc::clone(inner),
            lock: Some(lock),
        };
        thread::spawn(move || {
            let inner = Arc::clone(&over.inner);
            loop {
                let trouble = inner.fly().err().map(|e| in_words(&e));
                let mut now = locked(&inner.now);
                if trouble.is_some() || !std::mem::take(&mut now.again) {
                    over.end(&mut now, trouble);
                    break;
                }
            }
        });
        Ok(())
    }

    /// A verb for the task that is running. Pressing one also takes back an
    /// earlier Start that has not begun yet.
    fn steer(&self, task: i64, control: Control) -> Result<(), AppError> {
        let task = TaskId::at(Seq::new(task));
        locked(&self.0.now).again = false;
        match locked(&self.0.desk).request(task, control)? {
            Delivered::ToTheWorker => Ok(()),
            Delivered::LoggedOnly | Delivered::NotInFlight { .. } => Err(AppError::Refused(
                "That task is not running any more, so nothing was changed.".to_owned(),
            )),
        }
    }

    fn stop(&self, task: i64) -> Result<(), AppError> {
        let id = TaskId::at(Seq::new(task));
        if self.0.in_flight.flying() == Some(id) {
            return self.steer(task, Control::Kill);
        }
        self.not_elsewhere(id)?;
        ops::finish(
            &self.0.at,
            cli::TaskRef(task),
            Some("removed on the web page"),
            ops::Finish::Reject,
            &mut io::sink(),
        )
    }

    fn go_on(&self, task: i64) -> Result<(), AppError> {
        let id = TaskId::at(Seq::new(task));
        self.held(id)?;
        locked(&self.0.desk).request(id, Control::Resume)?;
        self.start()
    }

    fn redirect(&self, task: i64, prompt: &str) -> Result<(), AppError> {
        let id = TaskId::at(Seq::new(task));
        let prompt = prompt.trim();
        if prompt.is_empty() {
            return Err(AppError::Refused("Say what to do instead.".to_owned()));
        }
        let control = Control::Redirect {
            prompt: prompt.to_owned(),
        };
        if self.0.in_flight.flying() == Some(id) {
            return self.steer(task, control);
        }
        // Paused already, so there is no worker to acknowledge the new words. It
        // is on the log as taken, which is what the next attempt reads.
        let mut store = self.answered(id, prompt)?;
        locked(&self.0.desk).request(id, control.clone())?;
        store.append(Event::ControlApplied { task: id, control })?;
        self.start()
    }

    fn answer(&self, asked: i64, allowed: bool) -> Result<(), AppError> {
        if self.0.questions.answer(Seq::new(asked), allowed)? {
            return Ok(());
        }
        Err(AppError::Refused(
            "That question is not open any more.".to_owned(),
        ))
    }

    /// The log, if this task is paused.
    fn held(&self, task: TaskId) -> Result<Store, AppError> {
        let store = ops::open_log(&ops::ground(&self.0.at)?.home)?;
        match ops::row(&store, task)?.state {
            TaskState::Holding { .. } => Ok(store),
            _ => Err(AppError::Refused(
                "Only a paused task can go on.".to_owned(),
            )),
        }
    }

    /// The log, if this task is paused or waits for the operator. The words
    /// answer its question then, and it is paused at the work it left.
    fn answered(&self, task: TaskId, words: &str) -> Result<Store, AppError> {
        let mut store = ops::open_log(&ops::ground(&self.0.at)?.home)?;
        let TaskState::AwaitingOrders { prompt, .. } = ops::row(&store, task)?.state else {
            return self.held(task);
        };
        let left = store
            .task_history(task)?
            .iter()
            .rev()
            .find(|l| matches!(l.event, Event::CheckpointTaken { .. }))
            .map(|l| CheckpointId::at(l.seq));
        let Some(checkpoint) = left else {
            return Err(AppError::Refused(
                "That task left no work to go on from. Order it again as a new task.".to_owned(),
            ));
        };
        store.append(Event::OperatorAnswered {
            task,
            prompt,
            answer: words.to_owned(),
        })?;
        ops::command(&mut store, task, Command::Hold { checkpoint })?;
        Ok(store)
    }

    fn not_elsewhere(&self, task: TaskId) -> Result<(), AppError> {
        let store = ops::open_log(&ops::ground(&self.0.at)?.home)?;
        match ops::row(&store, task)?.state {
            TaskState::Deployed { .. } | TaskState::Engaged { .. } => Err(AppError::Refused(
                "This page did not start that run. Stop it in its terminal.".to_owned(),
            )),
            _ => Ok(()),
        }
    }
}

impl Crew for Runner {
    fn order(&self, order: Order) -> Result<(), String> {
        match order {
            Order::Start => self.start(),
            Order::Pause { task } => self.steer(task, Control::Pause),
            Order::Continue { task } => self.go_on(task),
            Order::Stop { task } => self.stop(task),
            Order::Redirect { task, prompt } => self.redirect(task, &prompt),
            Order::Answer { asked, allowed } => self.answer(asked, allowed),
        }
        .map_err(|e| in_words(&e))
    }
}

impl Inner {
    fn fly(&self) -> Result<(), AppError> {
        let ground = ops::ground(&self.at)?;
        let mut out = io::stdout();
        let args = self.with_model()?;
        let ready = fleet::prepare(&ground, &args, &mut out)?;
        let edge = Edge {
            in_flight: self.in_flight.clone(),
            stand_down: self.stand_down.clone(),
            live: Some(Arc::clone(&self.live)),
            permit: Some(Arc::clone(&self.questions) as _),
        };
        let sortie = fleet::fly(&ground, &args, ready, edge)?;
        fleet::report(&sortie, &mut out)
    }

    /// The arguments with a model in them. Nobody has to name one: the one that
    /// is loaded is the one that is meant.
    fn with_model(&self) -> Result<cli::Run, AppError> {
        let mut args = self.args.clone();
        if ops::model_name(args.model.as_deref()).is_ok() {
            return Ok(args);
        }
        let base = ops::base_url(args.base_url.as_deref());
        let refuse = |sentence: String| Err(AppError::Refused(sentence));
        match confirm::served(&base, ops::api_key().as_deref())? {
            Listing::Loaded(ids, _) | Listing::Available(ids) if ids.len() == 1 => {
                args.model = ids.into_iter().next();
                Ok(args)
            }
            Listing::Loaded(ids, _) if ids.is_empty() => refuse(
                "No model is loaded. Load one in LM Studio, then press Start again.".to_owned(),
            ),
            listing => refuse(format!(
                "There is more than one model to choose from: {}. Keep one loaded, or start \
                 `abcc serve` with --model.",
                listing.ids().join(", ")
            )),
        }
    }
}

/// The end of a run, also of one that ended in a panic.
struct Over {
    inner: Arc<Inner>,
    /// Gone once the end has been told.
    lock: Option<FleetLock>,
}

impl Over {
    /// All of it while nobody else has `now`. A click in between would start a
    /// new run, and the end of the old one would then be told about the new one.
    fn end(&mut self, now: &mut Now, trouble: Option<String>) {
        self.inner.in_flight.released();
        self.inner.live.turn();
        self.inner.live.status(Status {
            running: false,
            trouble,
        });
        self.lock = None;
        now.running = false;
    }
}

impl Drop for Over {
    fn drop(&mut self) {
        if self.lock.is_some() {
            let inner = Arc::clone(&self.inner);
            let why = "The run broke off. The terminal of `abcc serve` says why.";
            self.end(&mut locked(&inner.now), Some(why.to_owned()));
        }
    }
}

/// What went wrong, for somebody who is looking at a page and not at a terminal.
fn in_words(e: &AppError) -> String {
    match e {
        AppError::Confirm(confirm::ConfirmError::Transport { .. }) => {
            "The model server does not answer. In LM Studio, turn the local server on, then \
             press Start again."
                .to_owned()
        }
        other => other.to_string(),
    }
}

fn locked<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(PoisonError::into_inner)
}
