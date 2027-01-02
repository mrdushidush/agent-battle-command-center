//! `abcc fleet` — attempts until the board is quiet, on one slot.
//!
//! This is [`crate::run`] with the loop that `PLAN.md`'s Fleet milestone owes:
//! admission picks the task, the budget decides how many attempts it gets, and
//! the recommendation the driver returns is finally received by something. The
//! setup is `run`'s and deliberately identical — boot first, `RunStarted` before
//! anything else, the model confirmed before the board is touched — because two
//! entry points that set up differently are two things that can disagree about
//! what a run is.
//!
//! # 🚨 The control desk, and the one thing it makes the operator type
//!
//! [`Desk`](crate::desk::Desk) is **one task's** control channel and a sortie
//! moves between tasks, so this command uses [`FleetDesk`] instead. It differs in
//! exactly one thing: **every verb names its task.** `halt t42`, not `halt`.
//!
//! That is not ceremony. A desk bound to whichever task happened to be in flight
//! would send a verb to a task the operator was not looking at, and the window is
//! the length of a keystroke — the operator reads `t42 flying`, types `kill`, and
//! t42 lands while their hand is moving. Naming the task turns a mis-delivery
//! into a refusal, and `slot` answers *what is flying* without changing anything.
//!
//! ⚠ Two orders here are the sortie's rather than a task's. `ground` says **admit
//! nothing more**: what is in flight is flown out and landed normally, which is
//! the stop that was missing — before it, ending a sortie early meant killing an
//! attempt nobody objected to, or `Ctrl-C`. And `slot` is a question, which is
//! the other thing a fleet operator has that a run operator does not: somewhere
//! for the answer to have moved on to.

use std::io::Write;
use std::sync::Arc;
use std::thread;

use abcc_core::event::Event;
use abcc_core::run::Mode;
use abcc_core::seq::{TaskId, UnitId};
use abcc_core::task::TaskState;
use abcc_drive::plan::Planner;
use abcc_drive::{DriveError, Driver};
use abcc_engine::control::{ControlPoint, InFlight};
use abcc_engine::openai::OpenAiCompat;
use abcc_engine::permit::Permit;
use abcc_engine::provider::Provider;
use abcc_engine::tools::Tier;
use abcc_engine::turn::Limits;
use abcc_fleet::{Fleet, Grounded, Sortie, StandDown, budget};
use abcc_store::Store;
use abcc_web::Live;

use crate::desk::{FleetDesk, ORDERS};
use crate::live::Tap;
use crate::lock::FleetLock;
use crate::{AppError, Invocation, checks, cli, land, models, ops, run};

/// Fly attempts until nothing is admissible, and report every one of them.
///
/// # Errors
///
/// [`AppError`] — no repository, an unconfirmed model, or anything the fleet
/// could not do.
pub fn sortie(
    invocation: &Invocation,
    args: &cli::Run,
    out: &mut impl Write,
) -> Result<(), AppError> {
    let ground = ops::ground(invocation)?;
    let _lock = FleetLock::take(&ground.home, args.base_url.as_deref())?;
    let args = &models::for_a_terminal(args, out)?;
    let mut ready = prepare(&ground, args, out)?;

    let edge = Edge::default();
    // Opened here for `run`'s reason: opening a `Store` rebuilds the projection,
    // which is a write, and doing that underneath a running attempt would be a
    // second writer doing something much larger than one row.
    let desk = FleetDesk::open(
        &ground.home.log(),
        edge.in_flight.clone(),
        edge.stand_down.clone(),
    )?;

    writeln!(
        out,
        "\nfleet   one slot at {}, {} attempts per task, on {}\n\
         control: type one of [{ORDERS}] and press enter\n\
         \u{26a0} every verb names its task \u{2014} the slot moves, so `slot` says what is on it\n\
         watch:  abcc watch, in another terminal\n",
        // The ceiling is printed whether or not it was set, because a capped slot
        // is otherwise invisible until a role asks for something and is refused
        // — and the operator reading this line is the one who set it.
        args.ceiling.unwrap_or(Tier::Exec),
        budget::ATTEMPTS,
        ready.model.model
    )?;
    out.flush()?;
    // Detached, and never joined: it blocks on stdin, and on a terminal stdin
    // does not end. `main` returning is what stops it.
    thread::spawn(move || desk.serve(std::io::stderr()));

    report(&fly(&ground, args, &mut ready, edge)?, out)
}

/// What a console gives a sortie: where to publish the task it is on, the flag
/// that ends it, and, on the web page, who hears the model, who is asked about a
/// command, and who wants to know when a task is through.
#[derive(Default)]
pub(crate) struct Edge {
    pub in_flight: InFlight,
    pub stand_down: StandDown,
    pub live: Option<Arc<Live>>,
    pub permit: Option<Arc<dyn Permit>>,
    pub landed: Option<Arc<dyn Fn(TaskId) + Send + Sync>>,
}

/// A log that is in order and a model that is really there.
pub(crate) struct Ready {
    store: Store,
    model: run::Confirmed,
}

/// Close what an earlier program left open, then ask the model server.
///
/// The caller holds the [`FleetLock`]: this closes every open attempt.
pub(crate) fn prepare(
    ground: &ops::Ground,
    args: &cli::Run,
    out: &mut impl Write,
) -> Result<Ready, AppError> {
    let mut store = Store::open(&ground.home.log())?;
    let reconciled = store.boot()?;
    run::report_boot(&reconciled, out)?;

    store.append(Event::RunStarted {
        mode: Mode::SinglePlayer,
        version: crate::VERSION.to_owned(),
        pid: std::process::id(),
    })?;

    // Before the board is touched, for the same reason `run` does it here:
    // everything after this point costs real time and would be about the wrong
    // model.
    let model = run::confirm_model(&mut store, args, out)?;
    Ok(Ready { store, model })
}

fn provider(args: &cli::Run, live: Option<Arc<Live>>) -> Result<Box<dyn Provider>, AppError> {
    let mut plain = OpenAiCompat::new(&ops::base_url(args.base_url.as_deref()))?;
    if let Some(key) = ops::api_key() {
        plain = plain.with_api_key(key);
    }
    Ok(match live {
        Some(live) => Box::new(Tap {
            inner: plain,
            live,
            secrets: ops::secrets(),
        }),
        None => Box::new(plain),
    })
}

fn limits(args: &cli::Run, evict_window: Option<usize>) -> Limits {
    Limits {
        evict_window,
        ..run::limits_for(args)
    }
}

/// Give the CTO something to do, or QA something to read that is no task. Whatever
/// comes of it waits for the operator.
pub(crate) fn cto(
    ground: &ops::Ground,
    args: &cli::Run,
    ready: &mut Ready,
    live: Arc<Live>,
    work: impl FnOnce(&mut Planner<'_>) -> Result<(), DriveError>,
) -> Result<(), AppError> {
    let provider = provider(args, Some(live))?;
    let mut cto = Planner {
        store: &mut ready.store,
        repo: &ground.repo,
        provider: provider.as_ref(),
        model: ready.model.model.clone(),
        worktrees: &ground.home.worktrees(),
        limits: limits(args, ready.model.evict_window),
        secrets: ops::secrets(),
    };
    Ok(work(&mut cto)?)
}

/// Run the checks over everything that was done for these tasks, and win them if
/// the checks agree. Nobody needs a model for that.
///
/// The caller holds the [`FleetLock`], like for [`prepare`].
pub(crate) fn close(
    ground: &ops::Ground,
    args: &cli::Run,
    tasks: &[TaskId],
    in_flight: &InFlight,
) -> Result<Vec<TaskId>, AppError> {
    let mut store = Store::open(&ground.home.log())?;
    store.boot()?;
    let provider = provider(args, None)?;
    let toolchain = checks::typed(&ground.home)?;
    let mut won = Vec::new();
    for task in tasks {
        let from = land::to_check(ground, &store, *task)?;
        let worktrees = ground.home.worktrees();
        let mut driver = Driver::new(&mut store, &ground.repo, provider.as_ref(), "", worktrees)
            .secrets(ops::secrets());
        if let Some(toolchain) = toolchain {
            driver = driver.toolchain(toolchain);
        }
        let (mut control, handle) = ControlPoint::new();
        in_flight.takes(*task, handle);
        let closed = driver.close(*task, UnitId(0), from, &mut control);
        in_flight.released();
        if matches!(closed?, TaskState::Accomplished { .. }) {
            won.push(*task);
        }
    }
    Ok(won)
}

pub(crate) fn fly(
    ground: &ops::Ground,
    args: &cli::Run,
    ready: &mut Ready,
    edge: Edge,
) -> Result<Sortie, AppError> {
    let Ready { store, model } = ready;
    let provider = provider(args, edge.live)?;

    let mut fleet = Fleet::new(
        store,
        &ground.repo,
        provider.as_ref(),
        model.model.clone(),
        ground.home.worktrees(),
    )
    .limits(limits(args, model.evict_window))
    .secrets(ops::secrets())
    .in_flight(edge.in_flight)
    .stand_down(edge.stand_down);
    if let Some(ceiling) = args.ceiling {
        fleet = fleet.ceiling(ceiling);
    }
    if let Some(toolchain) = checks::typed(&ground.home)? {
        fleet = fleet.toolchain(toolchain);
    }
    if let Some(permit) = edge.permit {
        fleet = fleet.permit(permit);
    }
    if let Some(landed) = edge.landed {
        fleet = fleet.landed(landed);
    }
    Ok(fleet.sortie()?)
}

/// Every attempt, then why the sortie came down.
///
/// 🚨 The attempts are printed in full and **before** the summary, for the
/// reason the gate's rungs are printed before their headline: a summary read
/// first is a summary that gets believed.
pub(crate) fn report(sortie: &Sortie, out: &mut impl Write) -> Result<(), AppError> {
    for landed in &sortie.flown {
        run::report(landed, out)?;
    }

    let flown = sortie.flown.len();
    writeln!(out, "\n{}", "-".repeat(60))?;
    writeln!(
        out,
        "sortie  {flown} attempt(s) flown, {}",
        match sortie.grounded {
            Grounded::Quiet => "and nothing is standing by".to_owned(),
            Grounded::Operator => "and you stopped one".to_owned(),
            // ⚠ Said as what it is: the sortie came down because it was told to,
            // and whatever was flying at the time landed normally.
            Grounded::StoodDown =>
                "and you stood the sortie down — anything still standing by was not admitted"
                    .to_owned(),
            // Not softened: this is the landing having got something wrong, and
            // the sortie stopped rather than spending the GPU on a loop.
            Grounded::HeldBack { task } => format!(
                "then stopped: {task} is standing by with its budget already spent, \
                 which the landing should have made impossible"
            ),
        }
    )?;

    let waiting: Vec<String> = sortie
        .flown
        .iter()
        .filter(|l| matches!(l.state, TaskState::AwaitingOrders { .. }))
        .map(|l| l.attempt.to_string())
        .collect();
    if !waiting.is_empty() {
        writeln!(
            out,
            "\n{} attempt(s) are waiting on you: {}\n\
             Read each checkpoint, then `abcc accept <task>` or `abcc reject <task>`.",
            waiting.len(),
            waiting.join(", ")
        )?;
    }
    Ok(())
}
