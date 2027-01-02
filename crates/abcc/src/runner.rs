//! The run that `abcc serve` flies itself, and the page's buttons.
//!
//! A verb reaches a running attempt through memory, so the buttons only work on
//! a run of this process. One started in a terminal is shown and not steered.

use std::fmt::Write as _;
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;

use abcc_core::attempt::{self, AttemptOutcome, Cause};
use abcc_core::event::{Control, Event, Logged};
use abcc_core::order::{Order as Waiting, Planned, Said, Standing, orders};
use abcc_core::outcome::Why;
use abcc_core::seq::{CheckpointId, MissionId, Seq, TaskId};
use abcc_core::talk::{self, Talk};
use abcc_core::task::{AbortReason, Command, TaskState};
use abcc_engine::control::{ControlHandle, ControlPoint, InFlight};
use abcc_fleet::StandDown;
use abcc_store::{Applied, Base, Store, Together};
use abcc_vcs::VcsError;
use abcc_web::{Crew, Live, Order, Status};

use crate::ask::Questions;
use crate::confirm::{self, Listing};
use crate::desk::{Delivered, FleetDesk};
use crate::fleet::{self, Edge};
use crate::fun::read_all;
use crate::lmstudio::Server;
use crate::lock::FleetLock;
use crate::reviewer::{self, Setting};
use crate::reviews::Reviews;
use crate::whole::Wholes;
use crate::{AppError, Invocation, checks, cli, land, models, operator, ops};

/// As many bytes as an order may have: about ten pages.
const LONGEST_ORDER: usize = 30_000;

pub(crate) struct Runner(Arc<Inner>);

pub(crate) struct Inner {
    pub(crate) at: Invocation,
    args: cli::Run,
    in_flight: InFlight,
    /// Ends the run after the task it is on. Every run has its own.
    stand_down: Mutex<StandDown>,
    /// What the CTO is at work on, an order or a talk, by the number of the
    /// mission or the task.
    planning: Mutex<Option<(Seq, ControlHandle)>>,
    questions: Arc<Questions>,
    pub(crate) live: Arc<Live>,
    pub(crate) reviews: Reviews,
    pub(crate) wholes: Wholes,
    /// Opened once, before any run, like every other console's.
    desk: Mutex<FleetDesk>,
    pub(crate) now: Mutex<Now>,
    /// One order at a time. Two open pages could accept a task and send it back in
    /// the same moment.
    pub(crate) orders: Mutex<()>,
    /// Somebody chose a model on the page, which counts more than the name that
    /// `abcc serve` was started with.
    chosen: AtomicBool,
}

#[derive(Default, PartialEq, Eq)]
enum Doing {
    #[default]
    Nothing,
    Running,
    /// A model is being loaded, and nothing else may happen until it is.
    Loading,
}

#[derive(Default)]
pub(crate) struct Now {
    doing: Doing,
    /// There is work for after this: Start was pressed while a run was coming
    /// down, or an order came while a model was being loaded.
    again: bool,
    /// The operator stopped the crew. It starts when they say so and not before.
    pub(crate) rests: bool,
    wish: Wish,
}

/// What the operator wants of this run. The larger one counts.
#[derive(Default, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Wish {
    /// To close a task that is done. No model has to be loaded for that.
    Close,
    /// To talk to the CTO and nothing else. Whoever asks what went wrong has not said
    /// that the crew should go on.
    Talk,
    #[default]
    Everything,
}

impl Runner {
    pub(crate) fn new(
        at: &Invocation,
        args: &cli::Run,
        live: Arc<Live>,
    ) -> Result<Runner, AppError> {
        let log = ops::ground(at)?.home.log();
        let in_flight = InFlight::default();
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
                StandDown::default(),
            )?),
            in_flight,
            stand_down: Mutex::default(),
            planning: Mutex::default(),
            live,
            reviews: Reviews::default(),
            wholes: Wholes::default(),
            now: Mutex::default(),
            orders: Mutex::default(),
            chosen: AtomicBool::new(false),
        })))
    }

    pub(crate) fn of(inner: &Arc<Inner>) -> Runner {
        Runner(Arc::clone(inner))
    }

    fn start(&self) -> Result<(), AppError> {
        self.start_with(locked(&self.0.now), Wish::Everything)
    }

    /// Start, for work that came back by itself. Somebody who stopped the crew in
    /// the meantime does not want that: the work waits for the next Start then.
    pub(crate) fn start_unless_it_rests(&self) {
        let now = locked(&self.0.now);
        if !now.rests {
            self.start_after_loading(now, Wish::Everything);
        }
    }

    /// If the crew is at work already, it goes on after that.
    fn start_with(&self, mut now: MutexGuard<'_, Now>, wish: Wish) -> Result<(), AppError> {
        let inner = &self.0;
        if now.doing == Doing::Running {
            now.rests &= wish != Wish::Everything;
            now.wish = now.wish.max(wish);
            now.again = true;
            inner.wholes.step_aside();
            return Ok(());
        }
        let lock = inner.free(&now)?;
        // Not before: a Start that was refused changes nothing.
        now.rests &= wish != Wish::Everything;
        now.wish = wish;
        now.doing = Doing::Running;
        now.again = false;
        inner.live.status(Status {
            running: true,
            ..Status::default()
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

    /// Start, for something that is on the log by now. If nothing can run at the
    /// moment it waits there, and Start says why: an error here would read as if
    /// the order had not been taken, and it would be given a second time. A model
    /// that is still being loaded is no reason to press it: the crew sets off as
    /// soon as the model is there.
    pub(crate) fn start_soon(&self) {
        self.start_after_loading(locked(&self.0.now), Wish::Everything);
    }

    fn start_after_loading(&self, mut now: MutexGuard<'_, Now>, wish: Wish) {
        if now.doing == Doing::Loading {
            now.wish = if now.again { now.wish.max(wish) } else { wish };
            now.again = true;
            return;
        }
        let _ = self.start_with(now, wish);
    }

    /// Loads a model as the only one. It takes a while, so this only begins it,
    /// and the page hears about the rest in the status.
    fn load(&self, model: String) -> Result<(), AppError> {
        let inner = &self.0;
        let mut now = locked(&inner.now);
        let mut over = Over {
            inner: Arc::clone(inner),
            lock: Some(inner.free(&now)?),
        };
        now.doing = Doing::Loading;
        now.again = false;
        inner.chosen.store(true, Ordering::Relaxed);
        inner.live.status(Status {
            loading: Some(model.clone()),
            ..Status::default()
        });
        thread::spawn(move || {
            let inner = Arc::clone(&over.inner);
            let trouble = models::load(&inner.server(), &model).err();
            let mut now = locked(&inner.now);
            let waits = std::mem::take(&mut now.again) && trouble.is_none();
            over.end(&mut now, trouble.map(|e| in_words(&e)));
            if waits {
                let wish = now.wish;
                let _ = Runner::of(&inner).start_with(now, wish);
            }
        });
        Ok(())
    }

    fn unload(&self) -> Result<(), AppError> {
        let now = locked(&self.0.now);
        let _lock = self.0.free(&now)?;
        models::unload(&self.0.server())
    }

    /// A verb for the task that is running. Pressing one also takes back an
    /// earlier Start that has not begun yet.
    fn steer(&self, task: i64, control: Control) -> Result<(), AppError> {
        let task = TaskId::at(Seq::new(task));
        {
            let mut now = locked(&self.0.now);
            now.again = false;
            now.rests = !matches!(control, Control::Redirect { .. });
        }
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
        let mut store = self.not_elsewhere(id)?;
        if matches!(
            ops::row(&store, id)?.state,
            TaskState::Accomplished { .. } | TaskState::Failed { .. }
        ) {
            not_on_the_branch(&store, id)?;
            nothing_on_top(&store, id)?;
            let reason = AbortReason::Operator { by: operator() };
            return ops::command(&mut store, id, Command::Overrule { reason }).map(drop);
        }
        ops::finish(
            &self.0.at,
            cli::TaskRef(task),
            Some("removed on the web page"),
            ops::Finish::Reject,
            &mut io::sink(),
        )?;
        self.hush(id.born());
        Ok(())
    }

    fn go_on(&self, task: i64) -> Result<(), AppError> {
        let id = TaskId::at(Seq::new(task));
        let (mut store, state) = self.row(id)?;
        match state {
            // It was to be closed and the program ended before that: this goes on with it.
            TaskState::Holding { .. } if is_to_be_closed(&store.task_history(id)?) => {
                self.start_after_loading(locked(&self.0.now), Wish::Close);
                return Ok(());
            }
            TaskState::Holding { .. } => {}
            // It was stuck, and this is the answer to its question. Whoever goes on
            // from there is told what stopped the work.
            TaskState::AwaitingOrders { prompt, .. } => {
                let checkpoint = left(&store, id)?;
                store.append(Event::OperatorAnswered {
                    task: id,
                    prompt,
                    answer: "Try it again.".to_owned(),
                })?;
                ops::command(&mut store, id, Command::Hold { checkpoint })?;
            }
            _ => {
                return Err(AppError::Refused(
                    "Only a task that is paused or stuck can go on.".to_owned(),
                ));
            }
        }
        self.hush(id.born());
        locked(&self.0.desk).request(id, Control::Resume)?;
        self.start_soon();
        Ok(())
    }

    fn redirect(&self, task: i64, prompt: &str) -> Result<(), AppError> {
        let id = TaskId::at(Seq::new(task));
        // Without the keys that are in it: it goes on the log in three places.
        let prompt = ops::said(prompt.trim());
        if prompt.is_empty() {
            return Err(AppError::Refused("Say what to do instead.".to_owned()));
        }
        let control = Control::Redirect {
            prompt: prompt.clone(),
        };
        // The new words may ask for what was refused before.
        self.0.questions.forget_refusals(id);
        if self.0.in_flight.flying() == Some(id) {
            return self.steer(task, control);
        }
        let (mut store, state) = self.row(id)?;
        let onto_hold = match state {
            TaskState::Holding { .. } => None,
            TaskState::AwaitingOrders { prompt: asked, .. } => {
                let checkpoint = left(&store, id)?;
                store.append(Event::OperatorAnswered {
                    task: id,
                    prompt: asked,
                    answer: prompt,
                })?;
                Some(Command::Hold { checkpoint })
            }
            TaskState::Accomplished { .. } | TaskState::Failed { .. } => {
                not_on_the_branch(&store, id)?;
                nothing_on_top(&store, id)?;
                let checkpoint = left(&store, id)?;
                Some(Command::SendBack { checkpoint })
            }
            _ => {
                return Err(AppError::Refused(
                    "That task can't be sent on now.".to_owned(),
                ));
            }
        };
        // There is no worker to acknowledge the new words, so they go on the log
        // as taken, which is what the next attempt reads. They go there before
        // the task is on hold: the crew may be at work on another task, and it
        // takes this one up at that moment, with the last words it finds.
        locked(&self.0.desk).request(id, control.clone())?;
        store.append(Event::ControlApplied { task: id, control })?;
        if let Some(command) = onto_hold {
            ops::command(&mut store, id, command)?;
        }
        self.hush(id.born());
        self.start_soon();
        Ok(())
    }

    /// Something for the CTO, about a task that is stuck.
    fn talk(&self, task: i64, text: &str) -> Result<(), AppError> {
        let id = TaskId::at(Seq::new(task));
        let (mut store, state) = self.row(id)?;
        if !matches!(state, TaskState::AwaitingOrders { .. }) {
            return Err(AppError::Refused(
                "That task is not stuck any more, so there is nothing to talk about.".to_owned(),
            ));
        }
        let text = ops::said(text.trim());
        if text.len() > LONGEST_ORDER {
            return Err(AppError::Refused(
                "That is too long. Say it in fewer words.".to_owned(),
            ));
        }
        let waits = open_talk(&store, id)?.is_some_and(|t| t.standing == talk::Standing::Cto);
        if waits && (!text.is_empty() || self.at_work()) {
            return Err(AppError::Refused(
                "The CTO is still at work on an answer.".to_owned(),
            ));
        }
        // No model, or the program ended in the middle: it was said already.
        if !waits {
            store.append(Event::TalkSaid { task: id, text })?;
        }
        locked(&self.0.stand_down).order();
        self.start_after_loading(locked(&self.0.now), Wish::Talk);
        Ok(())
    }

    /// It is done, says the operator, although the crew got stuck on it.
    fn close(&self, task: i64) -> Result<(), AppError> {
        let id = TaskId::at(Seq::new(task));
        let (mut store, state) = self.row(id)?;
        let TaskState::AwaitingOrders { prompt, .. } = state else {
            return Err(AppError::Refused(
                "That task is not stuck any more, so there is nothing to close.".to_owned(),
            ));
        };
        let checkpoint = left(&store, id)?;
        // Nothing was changed and nothing had to be: then there is nothing to check.
        let ground = ops::ground(&self.0.at)?;
        land::fits_still(&ground, &store, id)?;
        if land::to_check(&ground, &store, id)?.is_none() {
            ops::finish(
                &self.0.at,
                cli::TaskRef(task),
                Some("closed on the web page: nothing had to be changed"),
                ops::Finish::Accept,
                &mut io::sink(),
            )?;
            self.hush(id.born());
            if waits_for_it(&store, id)? {
                self.start_unless_it_rests();
            }
            return Ok(());
        }
        store.append(Event::OperatorAnswered {
            task: id,
            prompt,
            answer: "It is done. Check it and close it.".to_owned(),
        })?;
        ops::command(&mut store, id, Command::Hold { checkpoint })?;
        self.hush(id.born());
        locked(&self.0.desk).request(id, Control::Close)?;
        locked(&self.0.stand_down).order();
        self.start_after_loading(locked(&self.0.now), Wish::Close);
        Ok(())
    }

    /// The operator read what the crew would be told, and wants it.
    fn agree(&self, task: i64) -> Result<(), AppError> {
        let id = TaskId::at(Seq::new(task));
        let (store, _) = self.row(id)?;
        let open = open_talk(&store, id)?;
        let Some(proposal) = open.as_ref().and_then(Talk::proposed) else {
            return Err(AppError::Refused(
                "The CTO has not said what the crew should do yet.".to_owned(),
            ));
        };
        self.redirect(task, proposal)
    }

    fn leave(&self, task: i64) -> Result<(), AppError> {
        let id = TaskId::at(Seq::new(task));
        let (mut store, _) = self.row(id)?;
        if open_talk(&store, id)?.is_some() {
            store.append(Event::TalkClosed { task: id })?;
            self.hush(id.born());
        }
        Ok(())
    }

    /// Stop the CTO, if it is at work on this. It may be done in this very moment,
    /// and then there is nothing to stop.
    fn hush(&self, about: Seq) {
        if let Some((at, handle)) = &*locked(&self.0.planning)
            && *at == about
        {
            let _ = handle.request(Control::Kill);
        }
    }

    fn at_work(&self) -> bool {
        locked(&self.0.now).doing != Doing::Nothing
    }

    /// The same order once more, for work that does not fit on the branch any
    /// more. They are new tasks with everything that was said about the old ones.
    fn again(&self, task: i64) -> Result<(), AppError> {
        let id = TaskId::at(Seq::new(task));
        let mut store = ops::open_log(&ops::ground(&self.0.at)?.home)?;
        let old = undecided(&store, id)?;
        let mission = ops::row(&store, id)?.mission;
        let mut tasks = Vec::new();
        for id in &old {
            let row = ops::row(&store, *id)?;
            let mut prompt = row.prompt;
            let mut level = 0;
            for logged in store.task_history(*id)? {
                match logged.event {
                    Event::TaskRated { level: l, .. } => level = l,
                    Event::ControlApplied {
                        control: Control::Redirect { prompt: more },
                        ..
                    } => {
                        let _ = write!(prompt, "\n\n{more}");
                    }
                    _ => {}
                }
            }
            // The page shows it above the button, as what the crew will be told.
            let open = open_talk(&store, *id)?;
            if let Some(proposal) = open.as_ref().and_then(Talk::proposed) {
                let _ = write!(prompt, "\n\n{proposal}");
            }
            tasks.push(Planned {
                title: row.title,
                prompt,
                level,
            });
        }
        let ends = ends(&store, old)?;
        store.together(|log| {
            let new = ops::new_tasks(log, mission, &tasks, "abcc")?;
            ends.into_iter()
                .zip(new)
                .try_for_each(|(old, by)| old.end(log, AbortReason::Superseded { by }))
        })?;
        self.start_soon();
        Ok(())
    }

    fn discard(&self, task: i64) -> Result<(), AppError> {
        let id = TaskId::at(Seq::new(task));
        let mut store = ops::open_log(&ops::ground(&self.0.at)?.home)?;
        let mut all = undecided(&store, id)?;
        for row in store.tasks()? {
            if row.state == TaskState::Queued && store.follows(row.id)?.contains(&id) {
                all.push(row.id);
            }
        }
        let ends = ends(&store, all)?;
        store.together(|log| {
            ends.into_iter()
                .try_for_each(|task| task.end(log, AbortReason::Operator { by: operator() }))
        })
    }

    fn give(&self, text: &str, plan: bool) -> Result<(), AppError> {
        let text = text.trim();
        if text.is_empty() {
            return Err(AppError::Refused("Say what you want done.".to_owned()));
        }
        if text.len() > LONGEST_ORDER {
            return Err(AppError::Refused(
                "That is too long for one order. Put the details into a file in the repository \
                 and name it here."
                    .to_owned(),
            ));
        }
        let mut store = ops::open_log(&ops::ground(&self.0.at)?.home)?;
        let mission = ops::new_order(&mut store, text)?;
        if !plan {
            return self.whole(mission.born().get());
        }
        self.plan_next();
        Ok(())
    }

    fn reply(&self, mission: i64, text: &str) -> Result<(), AppError> {
        let (mut store, order) = self.open_order(mission)?;
        let failed = matches!(order.said.last(), Some(Said::Failed(_)));
        if order.standing != Standing::Operator {
            return Err(AppError::Refused(
                "The CTO is still at work on that plan.".to_owned(),
            ));
        }
        let text = ops::said(text.trim());
        if text.is_empty() && !failed {
            return Err(AppError::Refused(
                "Say what should be different.".to_owned(),
            ));
        }
        let mission = order.mission;
        store.append(Event::PlanReplied { mission, text })?;
        self.plan_next();
        Ok(())
    }

    /// The CTO goes before the tasks that wait, but not into the middle of one.
    fn plan_next(&self) {
        locked(&self.0.stand_down).order();
        self.start_soon();
    }

    fn begin(&self, mission: i64, without: &[usize]) -> Result<(), AppError> {
        let (mut store, order) = self.open_order(mission)?;
        let Some(plan) = order.proposed() else {
            return Err(AppError::Refused(
                "There is no plan to agree to yet.".to_owned(),
            ));
        };
        let left: Vec<Planned> = plan
            .iter()
            .enumerate()
            .filter(|(at, _)| !without.contains(at))
            .map(|(_, task)| task.clone())
            .collect();
        if left.is_empty() {
            return Err(AppError::Refused(
                "No task is left in that plan. Drop the order instead.".to_owned(),
            ));
        }
        self.agreed(&mut store, order.mission, &left, "the CTO")
    }

    fn whole(&self, mission: i64) -> Result<(), AppError> {
        let (mut store, order) = self.open_order(mission)?;
        let mut prompt = order.text.clone();
        for said in &order.said {
            if let Said::Replied(words) = said
                && !words.is_empty()
            {
                let _ = write!(prompt, "\n\n{words}");
            }
        }
        let log = read_all(&store)?;
        let title = ops::mission_title(&log, order.mission).unwrap_or_default();
        let task = Planned {
            title: title.to_owned(),
            prompt,
            level: 0,
        };
        self.agreed(&mut store, order.mission, &[task], "")
    }

    fn agreed(
        &self,
        store: &mut Store,
        mission: MissionId,
        tasks: &[Planned],
        by: &str,
    ) -> Result<(), AppError> {
        store.together(|log| {
            log.append(Event::OrderClosed {
                mission,
                begun: true,
            })?;
            ops::new_tasks(log, mission, tasks, by)
        })?;
        self.start_soon();
        Ok(())
    }

    fn drop_order(&self, mission: i64) -> Result<(), AppError> {
        let (mut store, order) = self.open_order(mission)?;
        let mission = order.mission;
        store.append(Event::OrderClosed {
            mission,
            begun: false,
        })?;
        self.hush(mission.born());
        Ok(())
    }

    fn open_order(&self, mission: i64) -> Result<(Store, Waiting), AppError> {
        let store = ops::open_log(&ops::ground(&self.0.at)?.home)?;
        let order = orders(&read_all(&store)?)
            .into_iter()
            .find(|o| o.mission.born().get() == mission && o.standing != Standing::Closed)
            .ok_or_else(|| AppError::Refused("That order is not open any more.".to_owned()))?;
        Ok((store, order))
    }

    fn answer(&self, asked: i64, allowed: bool) -> Result<(), AppError> {
        if self.0.questions.answer(Seq::new(asked), allowed)? {
            return Ok(());
        }
        Err(AppError::Refused(
            "That question is not open any more.".to_owned(),
        ))
    }

    fn row(&self, task: TaskId) -> Result<(Store, TaskState), AppError> {
        let store = ops::open_log(&ops::ground(&self.0.at)?.home)?;
        let state = ops::row(&store, task)?.state;
        Ok((store, state))
    }

    fn not_elsewhere(&self, task: TaskId) -> Result<Store, AppError> {
        let (store, state) = self.row(task)?;
        match state {
            TaskState::Deployed { .. } | TaskState::Engaged { .. } => Err(AppError::Refused(
                "This page did not start that run. Stop it in its terminal.".to_owned(),
            )),
            _ => Ok(store),
        }
    }
}

impl Crew for Runner {
    fn order(&self, order: Order) -> Result<(), String> {
        let _one = locked(&self.0.orders);
        let decides = match order {
            Order::Accept { task, .. } | Order::Discard { task } | Order::Stop { task } => {
                Some(task)
            }
            _ => None,
        };
        match order {
            Order::Start => self.start(),
            Order::Pause { task } => self.steer(task, Control::Pause),
            Order::Continue { task } => self.go_on(task),
            Order::Stop { task } => self.stop(task),
            Order::Redirect { task, prompt } => self.redirect(task, &prompt),
            Order::Talk { task, text } => self.talk(task, &text),
            Order::Agree { task } => self.agree(task),
            Order::Leave { task } => self.leave(task),
            Order::Close { task } => self.close(task),
            Order::Answer { asked, allowed } => self.answer(asked, allowed),
            Order::Accept {
                task,
                attempt,
                unchecked,
            } => land::accept(&self.0.at, task, attempt, unchecked),
            Order::Again { task } => self.again(task),
            Order::Discard { task } => self.discard(task),
            Order::Give { text, plan } => self.give(&text, plan),
            Order::Reply { mission, text } => self.reply(mission, &text),
            Order::Begin { mission, without } => self.begin(mission, &without),
            Order::Whole { mission } => self.whole(mission),
            Order::Drop { mission } => self.drop_order(mission),
            Order::Review { task } => self.0.review(TaskId::at(Seq::new(task)), true),
            Order::Skip { mission } => self.0.reviews.skip(mission),
            Order::SkipWhole { mission } => self.0.wholes.skip(mission),
            Order::Reviewer { setting } => serde_json::from_value::<Setting>(setting)
                .map_err(|e| AppError::Refused(format!("Not a reviewer: {e}.")))
                .and_then(|setting| setting.keep()),
            Order::Checks { line } => {
                ops::ground(&self.0.at).and_then(|ground| checks::keep(&ground.home, &line))
            }
            Order::Load { model } => self.load(model),
            Order::Unload => self.unload(),
            Order::Settings { model, settings } => serde_json::from_value(settings)
                .map_err(|e| AppError::Refused(format!("Not a setting: {e}.")))
                .and_then(|settings| models::set(&self.0.server(), &model, settings)),
        }
        .map_err(|e| in_words(&e))?;
        if let Some(task) = decides {
            self.0.wholes.decided(task);
        }
        Ok(())
    }

    fn result(&self, task: i64) -> Result<serde_json::Value, String> {
        land::result(&self.0.at, task).map_err(|e| in_words(&e))
    }

    fn checks(&self) -> Result<serde_json::Value, String> {
        ops::ground(&self.0.at)
            .and_then(|ground| checks::overview(&ground))
            .map_err(|e| in_words(&e))
    }

    fn reviewer(&self) -> serde_json::Value {
        reviewer::overview()
    }

    fn is_busy(&self) -> Option<String> {
        let now = locked(&self.0.now);
        if now.doing != Doing::Nothing {
            return Some("The crew is at work here. Pause or stop it first.".to_owned());
        }
        self.0.reviews.busy()
    }

    fn models(&self) -> Result<serde_json::Value, String> {
        models::overview(&self.0.server()).map_err(|e| in_words(&e))
    }
}

impl Inner {
    fn fly(self: &Arc<Self>) -> Result<(), AppError> {
        let ground = ops::ground(&self.at)?;
        let mut out = io::stdout();
        // Before the orders are read: one that comes later ends this run early,
        // so that it is planned before the tasks that wait.
        let stand_down = StandDown::default();
        *locked(&self.stand_down) = stand_down.clone();
        self.close(&ground)?;
        if locked(&self.now).wish == Wish::Close {
            return Ok(());
        }
        let args = self.with_model()?;
        let mut ready = fleet::prepare(&ground, &args, &mut out)?;
        self.talk(&ground, &args, &mut ready)?;
        self.plan(&ground, &args, &mut ready)?;
        {
            let now = locked(&self.now);
            if now.wish != Wish::Everything || now.rests {
                return Ok(());
            }
        }
        let edge = Edge {
            in_flight: self.in_flight.clone(),
            stand_down,
            live: Some(Arc::clone(&self.live)),
            permit: Some(Arc::clone(&self.questions) as _),
            landed: Some({
                let inner = Arc::clone(self);
                Arc::new(move |task| inner.through_with(task))
            }),
        };
        let sortie = fleet::fly(&ground, &args, &mut ready, edge)?;
        fleet::report(&sortie, &mut out)?;
        self.read_wholes(&ground, &args, &mut ready)
    }

    fn through_with(self: &Arc<Self>, task: TaskId) {
        self.wholes.landed(task);
        self.has_landed(task);
    }

    /// Close the tasks that the operator holds for done, if the checks agree.
    fn close(self: &Arc<Self>, ground: &ops::Ground) -> Result<(), AppError> {
        let store = ops::open_log(&ground.home)?;
        let mut tasks = Vec::new();
        for row in store.tasks()? {
            // Nobody is at work now. One that looks like it was being closed when the
            // program ended, and is back in the queue in a moment.
            let stands = matches!(
                row.state,
                TaskState::Holding { .. }
                    | TaskState::Queued
                    | TaskState::Deployed { .. }
                    | TaskState::Engaged { .. }
            );
            if stands && is_to_be_closed(&store.task_history(row.id)?) {
                tasks.push(row.id);
            }
        }
        if tasks.is_empty() {
            return Ok(());
        }
        for task in fleet::close(ground, &self.args, &tasks, &self.in_flight)? {
            self.through_with(task);
            // The rest of its order waited for it, or QA reads all of it now.
            // Without either of them a model would be loaded for nothing.
            if waits_for_it(&store, task)? || undecided(&store, task)?.len() > 1 {
                let mut now = locked(&self.now);
                if !now.rests {
                    now.wish = Wish::Everything;
                }
            }
        }
        Ok(())
    }

    /// Whether the operator wants something else, or nothing at all.
    pub(crate) fn is_wanted_elsewhere(&self) -> bool {
        let now = locked(&self.now);
        now.again || now.rests
    }

    /// Plan every order that waits for the CTO.
    fn plan(
        &self,
        ground: &ops::Ground,
        args: &cli::Run,
        ready: &mut fleet::Ready,
    ) -> Result<(), AppError> {
        let store = ops::open_log(&ground.home)?;
        let waiting = || -> Result<Option<Waiting>, AppError> {
            let all = orders(&read_all(&store)?);
            Ok(all.into_iter().find(|o| o.standing == Standing::Plan))
        };
        let mut last = None;
        while let Some(order) = waiting()? {
            // Each of them ends up asked, planned, failed or dropped. If one does
            // not, going on here would never end.
            if last.replace(order.clone()).as_ref() == Some(&order) {
                break;
            }
            let (mut control, handle) = ControlPoint::new();
            *locked(&self.planning) = Some((order.mission.born(), handle));
            // Dropped while the model was being loaded.
            if waiting()?.is_none_or(|o| o.mission != order.mission) {
                *locked(&self.planning) = None;
                continue;
            }
            let live = Arc::clone(&self.live);
            let planned = fleet::cto(ground, args, ready, live, |cto| {
                cto.plan(&order, &mut control)
            });
            *locked(&self.planning) = None;
            planned?;
        }
        Ok(())
    }

    /// Answer everybody who waits for the CTO in a talk about a stuck task.
    fn talk(
        &self,
        ground: &ops::Ground,
        args: &cli::Run,
        ready: &mut fleet::Ready,
    ) -> Result<(), AppError> {
        let store = ops::open_log(&ground.home)?;
        let waiting = || -> Result<Option<Talk>, AppError> {
            let all = talk::talks(&read_all(&store)?);
            let mut all = all.into_iter();
            Ok(all.find(|t| t.standing == talk::Standing::Cto))
        };
        let mut last = None;
        while let Some(talk) = waiting()? {
            // Each of them ends up answered, failed or left. If one does not,
            // going on here would never end.
            if last.replace(talk.turn) == Some(talk.turn) {
                break;
            }
            let (mut control, handle) = ControlPoint::new();
            *locked(&self.planning) = Some((talk.task.born(), handle));
            // Left in the meantime.
            if waiting()?.is_none_or(|t| t.turn != talk.turn) {
                *locked(&self.planning) = None;
                continue;
            }
            let live = Arc::clone(&self.live);
            let answered = fleet::cto(ground, args, ready, live, |cto| {
                cto.talk(&talk, &mut control)
            });
            *locked(&self.planning) = None;
            answered?;
        }
        Ok(())
    }

    fn server(&self) -> Server {
        Server::of(&self.args)
    }

    /// The right to use the model, if nobody is using it.
    fn free(&self, now: &Now) -> Result<FleetLock, AppError> {
        let busy = |why: &str| Err(AppError::Refused(why.to_owned()));
        if now.doing == Doing::Loading {
            return busy("A model is still being loaded. Wait until it is ready.");
        }
        if now.doing == Doing::Running {
            return busy("A task is running with this model. Pause or stop it first.");
        }
        FleetLock::take(&ops::ground(&self.at)?.home, self.args.base_url.as_deref())
    }

    /// The arguments with a model in them. Nobody has to name one: the one that
    /// is loaded is the one that is meant.
    fn with_model(&self) -> Result<cli::Run, AppError> {
        let mut args = self.args.clone();
        let named = ops::model_name(args.model.as_deref()).ok();
        let named = named.filter(|_| !self.chosen.load(Ordering::Relaxed));
        let loading = |model: Option<&str>| {
            self.live.status(Status {
                running: true,
                loading: model.map(str::to_owned),
                ..Status::default()
            });
        };
        let server = self.server();
        let managed = models::for_a_run(&server, &mut args, named.clone(), |m| loading(Some(m)))?;
        loading(None);
        if managed || named.is_some() {
            return Ok(args);
        }
        // A server that only lists: whatever it holds is what there is.
        let refuse = |sentence: String| Err(AppError::Refused(sentence));
        match confirm::served(&server.base, server.key.as_deref())? {
            Listing::Loaded(ids, _) | Listing::Available(ids) if ids.len() == 1 => {
                args.model = ids.into_iter().next();
                Ok(args)
            }
            Listing::Loaded(ids, _) if ids.is_empty() => refuse(
                "No model is loaded. Load one on the model server, then press Start again."
                    .to_owned(),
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
            trouble,
            ..Status::default()
        });
        self.lock = None;
        now.doing = Doing::Nothing;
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

/// Whether closing is what the operator wanted last, and it has not happened yet.
fn is_to_be_closed(history: &[Logged]) -> bool {
    let last = history.iter().rev().find_map(|l| match &l.event {
        Event::ControlRequested { control, .. } => Some(*control == Control::Close),
        Event::AttemptStarted { cause, .. } if !matches!(cause, Cause::Close { .. }) => Some(false),
        // Unless the program ended in the middle of it, the checks have spoken.
        Event::AttemptEnded { outcome, .. } => match outcome {
            AttemptOutcome::HardFailure {
                why: Why::EngineError { detail },
            } if detail == attempt::ORPHANED => None,
            _ => Some(false),
        },
        _ => None,
    });
    last == Some(true)
}

/// Whether another task of the same order has not begun yet.
fn waits_for_it(store: &Store, task: TaskId) -> Result<bool, AppError> {
    let mission = ops::row(store, task)?.mission;
    let mut all = store.tasks()?.into_iter();
    Ok(all.any(|t| t.mission == mission && t.state == TaskState::Queued))
}

/// The talk about this task, if there is one that is not over.
fn open_talk(store: &Store, task: TaskId) -> Result<Option<Talk>, AppError> {
    let all = talk::talks(&store.task_history(task)?);
    let mut all = all.into_iter();
    Ok(all.find(|t| t.standing != talk::Standing::Closed))
}

/// This task and those it builds on whose work nobody has decided on, the first
/// one first. All of them are done, or stand still.
fn undecided(store: &Store, task: TaskId) -> Result<Vec<TaskId>, AppError> {
    let mut all = vec![task];
    while let Base::Work(before) = store.base(all[all.len() - 1])? {
        all.push(before);
    }
    for id in &all {
        if matches!(
            ops::row(store, *id)?.state,
            TaskState::Queued
                | TaskState::Deployed { .. }
                | TaskState::Engaged { .. }
                | TaskState::Commandeered { .. }
                | TaskState::Aborted { .. }
        ) {
            return Err(AppError::Refused(
                "That task is not done, or it was ended before.".to_owned(),
            ));
        }
    }
    not_on_the_branch(store, task)?;
    nothing_on_top(store, task)?;
    all.reverse();
    Ok(all)
}

/// Work that a later task has started from stays as it is.
pub(crate) fn nothing_on_top(store: &Store, task: TaskId) -> Result<(), AppError> {
    if let Some(later) = ops::built_on(store, task)? {
        let title = ops::row(store, later)?.title;
        return Err(AppError::Refused(format!(
            "A later task was built on this work: {title}. Decide on that one, and this one goes \
             with it."
        )));
    }
    Ok(())
}

/// A task that is about to be ended, and whether it was over before.
struct End {
    task: TaskId,
    over: bool,
}

fn ends(store: &Store, tasks: Vec<TaskId>) -> Result<Vec<End>, AppError> {
    let end = |task| {
        let state = ops::row(store, task)?.state;
        let over = matches!(
            state,
            TaskState::Accomplished { .. } | TaskState::Failed { .. }
        );
        Ok(End { task, over })
    };
    tasks.into_iter().map(end).collect()
}

impl End {
    fn end(self, log: &Together<'_>, reason: AbortReason) -> Result<(), AppError> {
        let command = if self.over {
            Command::Overrule { reason }
        } else {
            Command::Abort { reason }
        };
        match log.apply(self.task, command)? {
            Applied::Moved(_) => Ok(()),
            Applied::Refused { refusal, .. } => Err(AppError::Refused(refusal.to_string())),
        }
    }
}

/// The work a task left, which is what it goes on from.
pub(crate) fn left(store: &Store, task: TaskId) -> Result<CheckpointId, AppError> {
    store
        .task_history(task)?
        .iter()
        .rev()
        .find(|l| matches!(l.event, Event::CheckpointTaken { .. }))
        .map(|l| CheckpointId::at(l.seq))
        .ok_or_else(|| {
            AppError::Refused(
                "That task left no work to go on from. Order it again as a new task.".to_owned(),
            )
        })
}

pub(crate) fn not_on_the_branch(store: &Store, task: TaskId) -> Result<(), AppError> {
    let landed = |l: &Logged| matches!(l.event, Event::ChangeLanded { .. });
    if store.task_history(task)?.iter().any(landed) {
        return Err(AppError::Refused(
            "That work is on the branch already. Order what is missing as a new task.".to_owned(),
        ));
    }
    Ok(())
}

/// What went wrong, for somebody who is looking at a page and not at a terminal.
pub(crate) fn in_words(e: &AppError) -> String {
    match e {
        AppError::Confirm(confirm::ConfirmError::Transport { .. }) => {
            "The model server does not answer. Open LM Studio, turn its local server on, and try \
             again."
                .to_owned()
        }
        // What was run is for a log. What git says is for the one who looks.
        AppError::Vcs(VcsError::Git { stderr, .. }) if !stderr.is_empty() => {
            format!("git did not do it:\n{stderr}")
        }
        other => other.to_string(),
    }
}

pub(crate) fn locked<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(PoisonError::into_inner)
}
