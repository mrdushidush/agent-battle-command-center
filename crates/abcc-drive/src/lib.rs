//! The attempt driver: **Localize → Change**, over the log, the repository and
//! the engine.
//!
//! Four crates each hold one thing and none of them holds a run.
//! [`abcc_core`](../abcc_core/index.html) has the words, `abcc-store` writes them
//! down, `abcc-vcs` gives an attempt somewhere to work, and `abcc-engine` drives
//! one phase against a model. This crate is where those four meet, and it is the
//! last piece of the Skeleton milestone's engine: *one slot running one attempt
//! through Localize → Change on a real repo* (`PLAN.md` §3).
//!
//! It is a separate crate rather than a module of the engine on purpose. The turn
//! loop writes through [`abcc_engine::turn::Journal`] precisely so that it does
//! not depend on a `Store`; putting the composition inside `abcc-engine` would
//! put `rusqlite` behind that trait and make the seam decorative.
//!
//! # The six rules this driver holds
//!
//! 1. 🚨 **Only a measurement says `Accomplished`.** The Gate milestone made
//!    that word reachable and did not make it cheap: the driver runs
//!    [`abcc_gate::Gate`] over the snapshot pair and reads
//!    [`Headline::is_pass`], which is `Green` and nothing else — every declared
//!    rung measured, none of them red. A model's answer still reaches nothing:
//!    what it says is a `Claim`, and there is no function anywhere that turns one
//!    into an `Outcome`. ⚠ When no rung could measure — no toolchain profile in
//!    the tree — the ending is still
//!    [`AttemptOutcome::Uncertain`]`{ why: `[`Why::NoCheckerForArtifact`]` }` and
//!    the operator is still owed the question. 🚨 **And a measurement says it
//!    whether or not the model got as far as claiming to be finished** (the
//!    operator's ruling, 2026-09-10): `Green` under a `PhaseEnded::Unmeasured`
//!    lands `Accomplished` too, because the ladder reads the tree and the
//!    ending reads the conversation. The second limb of that ruling — *and
//!    updated* — needs no code: `Rung::Structural` refuses an unchanged tree
//!    and runs first, so `Green` already means the tree moved. What does need
//!    code is *who* moved it: an attempt whose coder never had a turn stands on
//!    the work of the one before it, and that is not done by being still green.
//! 2. **A failure before `AttemptStarted` leaves the task `Deployed`, and that is
//!    the design rather than a leak.** `Deployed`'s contract *is* "a slot is held
//!    and no attempt has started"; it is reaped on the spin-up bound and
//!    requeued by boot. Inventing a third recovery path here is how v1 ended up
//!    with a second one that had never run when it was needed (F166).
//! 3. **The checkpoint is the durable form of the work; the worktree is
//!    disposable.** Every ending except `Kill` takes a closing snapshot *in the
//!    worktree* before the worktree is removed, and writes it to a ref so
//!    `git gc --prune=now` cannot collect it (ADR-0007, F330).
//! 4. **The operator's verb is acknowledged on the log before anything acts on
//!    it.** `ControlApplied` is written first, then the work is disposed of the
//!    way [`Keep`] says.
//! 5. **What happens next is returned, not done.** [`Landed::next`] is a
//!    [`NextAction`] the fleet has not been built to receive yet — admission,
//!    slots and retry budget 2 are the Fleet milestone — so the driver runs one
//!    attempt and hands back its recommendation rather than acting on it.
//! 6. 🚨 **The Judge reports and the Judge's failure is not the attempt's.**
//!    [`Driver::judge`] runs after the ladder, reads what it measured, and
//!    attaches an [`abcc_core::outcome::Claim`] to the same [`Report`] through
//!    `Report::note` — which touches no `Outcome` and therefore no `Headline`.
//!    So [`ending`] is computed from the phase and the measurements and would be
//!    byte-for-byte the same if the review had never been asked for. A review
//!    that times out, says nothing or comes back malformed costs the operator a
//!    paragraph, never a verdict. See [`abcc_gate::judge`].

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use abcc_core::attempt::{AttemptOutcome, Cause, NextAction};
use abcc_core::event::{Control, Event, Logged};
use abcc_core::order::orders;
use abcc_core::outcome::{Headline, Outcome, Why};
use abcc_core::redact::Secrets;
use abcc_core::run::AttemptPhase;
use abcc_core::seq::{AttemptId, CheckpointId, PromptId, TaskId, UnitId};
use abcc_core::task::{AbortReason, Command, Refused, RequeueReason, TaskState};
use abcc_engine::control::{ControlPoint, Disposition, Keep, Stop, Watch};
use abcc_engine::head::Head;
use abcc_engine::permit::Permit;
use abcc_engine::provider::{Body, Provider, Schema, Thinking};
use abcc_engine::tools::Tier;
use abcc_engine::turn::{Limits, NoTools, PhaseEnded, PhaseReport, Tools, TurnLoop};
use abcc_engine::workspace::{Toolchain, Workspace};
use abcc_gate::{Gate, Measured, Rung, judge};
use abcc_store::{Applied, Base, Store, StoreError, TaskRow};
use abcc_vcs::{Repo, Sha, VcsError, Worktree, checkpoint_ref};

pub mod brief;
pub mod chat;
pub mod journal;
pub mod plan;
mod talk;

pub use chat::{Operator, Said};
pub use journal::StoreJournal;

/// Anything that stops the driver from running an attempt at all.
///
/// A *refused command* is in here and a *refused tool call* is not: the second is
/// a normal thing for a model to try and is recorded as [`Why::Denied`] on the
/// log, while the first means the caller asked the driver to run a task that was
/// not theirs to run.
#[derive(Debug, thiserror::Error)]
pub enum DriveError {
    #[error("the log: {0}")]
    Store(#[from] StoreError),
    #[error("git: {0}")]
    Vcs(#[from] VcsError),
    #[error("{what}: {source}")]
    Io {
        what: &'static str,
        #[source]
        source: std::io::Error,
    },
    #[error("no task {0} in the projection")]
    NoSuchTask(TaskId),
    #[error("{0} left no work to start from")]
    NothingLeft(TaskId),
    #[error("{command} was refused: {refusal}")]
    Refused {
        command: &'static str,
        refusal: Refused,
    },
    /// 🚨 **An attempt forks from a checkpoint the log cannot produce** — the
    /// `CheckpointTaken` at that position is missing, or its sha will not parse.
    ///
    /// ⚠ **This is deliberately an error and not a fallback to the operator's
    /// checkout**, because a silent fallback is F701 exactly: the attempt would
    /// open on a clean tree while `brief::redirected` told the model its
    /// parent's work was already there. A parent that legitimately kept nothing
    /// is not this — it produces no checkpoint id at all, and
    /// `Driver::fork_point` answers `None`.
    #[error("{attempt} forked from {at}, which {task}'s log cannot produce: {why}")]
    Lineage {
        task: TaskId,
        attempt: AttemptId,
        at: CheckpointId,
        why: &'static str,
    },
}

type Result<T> = std::result::Result<T, DriveError>;

/// Where one attempt got to, and what it cost.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Landed {
    pub attempt: AttemptId,
    pub outcome: AttemptOutcome,
    /// The task's state after the attempt ended — read back from the projection
    /// rather than assumed, because the transition function is the authority on
    /// where a command lands (ADR-0004).
    pub state: TaskState,
    /// The first phase of the attempt. That is the coder's when the scout's report
    /// was there already. See [`Landed::scouted`].
    pub localize: PhaseReport,
    /// `false` when nobody had to look around again: the attempt goes on from one
    /// that was cut short after its scout had reported.
    pub scouted: bool,
    /// `None` when the coder never started: the operator stopped the scout, or
    /// nothing worked. A scout that only comes back without a report is no reason.
    pub change: Option<PhaseReport>,
    /// The closing snapshot's sha. `None` only when the operator said `Kill`,
    /// which is the one verb that keeps nothing.
    pub kept: Option<String>,
    /// What the gate measured, when it ran.
    ///
    /// 🚨 `None` is not *the gate passed nothing* — it is *the gate was not
    /// asked*, and there are exactly two ways to get it: the last phase did not
    /// answer, so there is no artifact to measure, or the operator stopped the
    /// attempt. Measuring an attempt that ended in an absence would spend a cold
    /// build (55 s and 2.3 GB, F356) to learn what the ending already said.
    pub gate: Option<Measured>,
    /// 🚨 A **recommendation**, not an act. `None` when the ending was the
    /// operator's, because what happens after an operator stops something is the
    /// operator's and not the fleet's to propose.
    pub next: Option<NextAction>,
    /// How the review went, when it was asked for.
    ///
    /// 🚨 **Nothing in [`Landed`] is computed from this**, and that is the
    /// point: the review is a report. `None` is *not asked* — there was no
    /// measured tree to read, git would not produce the diff, or the diff is
    /// larger than [`judge::MAX_PATCH_CHARS`] — and an ending here that is not
    /// [`PhaseEnded::Answered`] is a review that did not happen, which is a
    /// different thing from a review that found nothing. What it *said* is on
    /// [`Measured::report`]'s claims, because that is where a `Claim` lives.
    pub judge: Option<PhaseEnded>,
}

/// One attempt, from `Queued` to wherever it honestly ends.
pub struct Driver<'a> {
    store: &'a mut Store,
    repo: &'a Repo,
    provider: &'a dyn Provider,
    model: String,
    worktrees: PathBuf,
    limits: Limits,
    /// An operator's chosen toolchain profile, overriding what the tree's
    /// witness files say.
    ///
    /// 🚨 **One profile per attempt, used by both the tool layer and the gate.**
    /// ADR-0008 calls a profile operator configuration, and two copies of it —
    /// one for the `run_tests` the model calls and one for the acceptance rung —
    /// would be two things that can disagree about what this repository's tests
    /// are. `None` is *detect it*, which is the normal case.
    toolchain: Option<Toolchain>,
    /// 🚨 **Whether the fleet still has an attempt in hand for this task,
    /// which is NOT the retry budget** — the budget is one number and it lives in
    /// one place, `abcc-fleet` (ADR-0010 §2; F392 is the donor defect where two
    /// mechanisms shared one integer and raising a per-phase budget by one
    /// silently deleted the top tier).
    ///
    /// The driver is told a derived fact rather than a count because **the
    /// landing has to be a state the recommendation can be acted on from**, and a
    /// task can only be handed to a person from inside the attempt that ran:
    /// `RequestOrders` is an edge out of `Engaged`, and by the time a fleet reads
    /// `Landed::next` the attempt is over. So a retryable ending with an attempt
    /// in hand lands `Queued` for the fleet to re-admit, and the same ending
    /// without one lands `AwaitingOrders` with a question that says the budget is
    /// spent (F548).
    ///
    /// Default `false`, which is what makes a bare `abcc run` honest: one attempt
    /// was bought, it produced an absence, and a person is asked.
    retry_available: bool,
    /// 🚨 **The slot's tool ceiling, which caps every head this attempt runs.**
    ///
    /// ADR-0014 §4 puts a ceiling on the role; this is the slot's half, and the
    /// effective ceiling is the narrower of the two. It reaches the turn loop and
    /// nothing else — there is no second copy for the gate, because the gate's
    /// rungs are the host's own checkers and are not something a model asked for.
    ///
    /// Default [`Tier::Exec`]: the slot allows whatever the role asks for, so an
    /// unset ceiling changes nothing.
    ceiling: Tier,
    /// 🚨 **The literals this process holds, on their way to the redactor**
    /// (ADR-0014 §5).
    ///
    /// The driver is the first place that has both the credential and the loop
    /// that writes the log, so it is where the exact half of the denylist is
    /// assembled. The shape half needs nothing and is on by default — a redactor
    /// configured *off* by an omitted builder call is the shape of control that
    /// protects only the paths somebody remembered.
    secrets: Secrets,
    /// Who is asked about a command that is not on the known list.
    permit: Option<Arc<dyn Permit>>,
    /// 🚨 **F646: the prompt a `redirect` named, carried into both briefs.**
    ///
    /// The operator stopped an attempt and said what to do instead. `Cause::Edit`
    /// records *that* they changed the question and names the attempt it forked
    /// from; it does not carry the words, because an attempt's cause is a fact
    /// about the fork and the prompt is a fact about the log. So the fleet folds
    /// it out of the `ControlApplied` the landing already wrote and hands it here.
    ///
    /// ⚠ It is an **addendum and not a replacement**. The task's own prompt still
    /// opens both briefs: a redirect that silently dropped it would leave the
    /// model working on a sentence with no task behind it, and the operator wrote
    /// the redirect expecting the task to still be the task.
    redirect: Option<String>,
    /// What a reviewer found in the work this attempt goes on from.
    review: Option<String>,
    /// The order this task came out of, in the operator's words.
    ordered: Option<String>,
}

impl<'a> Driver<'a> {
    /// `worktrees` is the directory attempt worktrees are made under, and it must
    /// be outside `repo`'s working tree — git refuses to nest one otherwise, and
    /// a worktree inside the tree it snapshots would be captured by the next
    /// `git add -A`.
    #[must_use]
    pub fn new(
        store: &'a mut Store,
        repo: &'a Repo,
        provider: &'a dyn Provider,
        model: impl Into<String>,
        worktrees: impl Into<PathBuf>,
    ) -> Driver<'a> {
        Driver {
            store,
            repo,
            provider,
            model: model.into(),
            worktrees: worktrees.into(),
            limits: Limits::default(),
            toolchain: None,
            retry_available: false,
            ceiling: Tier::Exec,
            secrets: Secrets::default(),
            permit: None,
            redirect: None,
            review: None,
            ordered: None,
        }
    }

    #[must_use]
    pub fn limits(mut self, limits: Limits) -> Driver<'a> {
        self.limits = limits;
        self
    }

    /// Use this toolchain profile instead of detecting one. See
    /// [`Driver::toolchain`](Driver#structfield.toolchain) — it reaches the tool
    /// layer and the gate together, on purpose.
    #[must_use]
    pub fn toolchain(mut self, toolchain: Toolchain) -> Driver<'a> {
        self.toolchain = Some(toolchain);
        self
    }

    /// Tell the driver whether the fleet has another attempt in hand for this
    /// task. See [`Driver::retry_available`](Driver#structfield.retry_available)
    /// — it decides the landing of a retryable ending and nothing else.
    #[must_use]
    pub fn retry_available(mut self, yes: bool) -> Driver<'a> {
        self.retry_available = yes;
        self
    }

    /// Give the redactor the values this process holds. See
    /// [`Driver::secrets`](Driver#structfield.secrets).
    #[must_use]
    pub fn secrets(mut self, secrets: Secrets) -> Driver<'a> {
        self.secrets = secrets;
        self
    }

    /// Cap every head this attempt runs at `ceiling`. See
    /// [`Driver::ceiling`](Driver#structfield.ceiling).
    #[must_use]
    pub fn ceiling(mut self, ceiling: Tier) -> Driver<'a> {
        self.ceiling = ceiling;
        self
    }

    /// Ask before a command that is not on the known list runs. Without this
    /// every command runs.
    #[must_use]
    pub fn permit(mut self, permit: Option<Arc<dyn Permit>>) -> Driver<'a> {
        self.permit = permit;
        self
    }

    /// Carry a redirect's prompt into this attempt's briefs. See
    /// [`Driver::redirect`](Driver#structfield.redirect).
    #[must_use]
    pub fn redirect(mut self, prompt: Option<String>) -> Driver<'a> {
        self.redirect = prompt;
        self
    }

    /// What a reviewer found, for both briefs.
    #[must_use]
    pub fn review(mut self, points: Option<String>) -> Driver<'a> {
        self.review = points;
        self
    }

    /// Run one attempt on `task` in `unit`, and land the task where its ending
    /// implies.
    ///
    /// The sequence is checkpoint → worktree → `AttemptStarted` → `Engage`, in
    /// that order, because everything before `AttemptStarted` can fail with
    /// nothing to tombstone: rule 2 in the module docs.
    ///
    /// # Errors
    ///
    /// [`DriveError`] — the log would not take a write, git would not give us a
    /// worktree, or a lifecycle command was refused.
    pub fn run(
        &mut self,
        task: TaskId,
        unit: UnitId,
        cause: Cause,
        control: &mut ControlPoint,
    ) -> Result<Landed> {
        let row = self.row(task)?;
        self.ordered = order_of(self.store, &row)?;
        self.rescue(&row)?;
        // 🚨 **F646: the way onto a slot depends on where the task was.**
        // `Deploy` is `Queued -> Deployed` and `Resume` is `Holding -> Deployed`;
        // they land on the same state, and this chooses which to *ask* rather
        // than whether it is allowed — `TaskState::apply` stays the one authority
        // on legality, which is F629's rule about a second `match` that can drift.
        let onto_slot = match row.state {
            TaskState::Holding { .. } => Command::Resume { unit },
            _ => Command::Deploy { unit },
        };
        self.command(task, onto_slot)?;

        let opened = self.open_workspace(&row, &cause, control.watch())?;

        let started = self.store.append(Event::AttemptStarted {
            task,
            unit,
            cause,
            checkpoint_from: Some(opened.opening.id),
        })?;
        let attempt = AttemptId::at(started.seq);
        self.command(task, Command::Engage { attempt })?;

        // Two phases, two heads, two bodies. The body cannot be shared across
        // them: a phase is a different frozen prefix, so continuing one body into
        // the other would be a cold prefill wearing a warm one's clothes.
        // 🚨 **F700, and it is read from `opened` rather than from `cause`.**
        // The refusal is only worth saying to a model standing on the tree that
        // was refused, and `Opened::continues` is the one place that says whether
        // it is.
        let refused = self.refusal_under(row.id, &opened)?;
        if let Some(report) = self.scouted_before(row.id, &opened)? {
            let change = self.change(&row, attempt, &opened, &report, refused.as_ref(), control)?;
            return self.land(&row, attempt, opened, Worked::Coder(&change), control);
        }
        let localize = self.phase(
            Call {
                attempt,
                phase: AttemptPhase::Localize,
                head: Head::Recon,
                tools: &opened.workspace,
                schema: None,
            },
            brief::localize(&row, &self.words(refused.as_ref())),
            control,
        )?;

        let found = match &localize {
            PhaseEnded::Answered { text, .. } => Some(text.clone()),
            PhaseEnded::Unmeasured { why, .. } if lost_itself(why) => {
                self.store.append(Event::Note {
                    text: format!("{attempt} the scout gave no report; the coder starts without"),
                })?;
                Some(brief::no_report(&self.looked_at(attempt)?))
            }
            PhaseEnded::Stopped { .. } | PhaseEnded::Unmeasured { .. } => None,
        };
        let change = match found {
            Some(found) => {
                Some(self.change(&row, attempt, &opened, &found, refused.as_ref(), control)?)
            }
            None => None,
        };

        let worked = match &change {
            Some(coder) => Worked::Both(&localize, coder),
            None => Worked::Scout(&localize),
        };
        self.land(&row, attempt, opened, worked, control)
    }

    /// The operator says that this task is done: run the checks over everything that
    /// was done for it, and win it if they agree. No model has a part in it.
    ///
    /// 2027-01-02: the crew had done the work in its first try, was cut off, and found
    /// nothing left to do in the next two. The CTO said that the task can be closed,
    /// and nothing could close it.
    ///
    /// On the log it is a try of its own, so that what the checks say has a place and
    /// the work can be accepted like any other. They measure everything since `from`,
    /// or the whole task without one, and not only this try, which changes nothing.
    ///
    /// # Errors
    ///
    /// [`DriveError`], like [`Driver::run`]. Checks that say no are none: the task
    /// then waits for the operator again, with what they said.
    pub fn close(
        &mut self,
        task: TaskId,
        unit: UnitId,
        from: Option<Sha>,
        control: &mut ControlPoint,
    ) -> Result<TaskState> {
        let row = self.row(task)?;
        self.rescue(&row)?;
        let history = self.store.task_history(task)?;
        let last = history.iter().rev();
        let mut last = last.filter(|l| matches!(l.event, Event::AttemptStarted { .. }));
        let Some(of) = last.next().map(|l| AttemptId::at(l.seq)) else {
            return Err(DriveError::NothingLeft(task));
        };
        let cause = Cause::Close { of };
        // The program ended while the checks ran, and the task is back in the queue.
        let take = match row.state {
            TaskState::Queued => Command::Deploy { unit },
            _ => Command::Resume { unit },
        };
        self.command(task, take)?;
        let mut opened = self.open_workspace(&row, &cause, control.watch())?;
        opened.measured_from = from.unwrap_or_else(|| opened.began.clone());
        let started = self.store.append(Event::AttemptStarted {
            task,
            unit,
            cause,
            checkpoint_from: Some(opened.opening.id),
        })?;
        let attempt = AttemptId::at(started.seq);
        self.command(task, Command::Engage { attempt })?;
        self.store.append(Event::AttemptPhaseEntered {
            attempt,
            phase: AttemptPhase::Measure,
        })?;
        let gate = self.gate(task, attempt, &opened, &opened.opening)?;
        let ending = match control.check() {
            // After the checks nothing is left that could be paused.
            Disposition::Stop(stop) if stop.control != Control::Pause => {
                self.store.append(Event::ControlApplied {
                    task,
                    control: stop.control.clone(),
                })?;
                stopped(&stop, attempt, Some(&opened.opening))
            }
            _ => measured(attempt, Some(&opened.opening), Some(&gate)),
        };
        self.close_worktree(task, opened.worktree)?;
        self.store.append(Event::AttemptEnded {
            task,
            attempt,
            outcome: ending.outcome,
        })?;
        self.put(task, attempt, ending.landing)
    }

    // -- the pieces --------------------------------------------------------

    /// The coder's turn.
    fn change(
        &mut self,
        row: &TaskRow,
        attempt: AttemptId,
        opened: &Opened,
        found: &str,
        refused: Option<&brief::Refusal>,
        control: &mut ControlPoint,
    ) -> Result<PhaseEnded> {
        self.phase(
            Call {
                attempt,
                phase: AttemptPhase::Change,
                head: Head::Builders,
                tools: &opened.workspace,
                schema: None,
            },
            brief::change(row, found, &self.words(refused)),
            control,
        )
    }

    /// What the scout reported in the attempt that was cut short before this one,
    /// or in the one before that. A pause is no reason to look around once more:
    /// that took 10 to 20 seconds each time somebody pressed Continue.
    ///
    /// ⚠ Only while the tree is the one that attempt left, which is what
    /// [`Opened::continues`] says. Somebody who took the task over in between may
    /// have changed what the report is about.
    fn scouted_before(&self, task: TaskId, opened: &Opened) -> Result<Option<String>> {
        let history = self.store.task_history(task)?;
        let mut before = opened.continues;
        while let Some(attempt) = before {
            let cut_short = history.iter().any(|logged| {
                matches!(&logged.event, Event::AttemptEnded { attempt: of, outcome, .. }
                    if *of == attempt && outcome.was_cut_short())
            });
            if !cut_short {
                break;
            }
            if let Some(report) = self.reported(attempt)? {
                let changed = self
                    .repo
                    .changed_between(&opened.began, &opened.opening.sha)?
                    .into_iter()
                    .map(|change| change.path)
                    .collect::<Vec<_>>();
                return Ok(Some(brief::reported_before(&report, &changed)));
            }
            // The same question once more for the one before it. `continues` has
            // answered it for the newest only.
            before = None;
            if let Some((cause, from)) = start_of(&history, attempt)
                && let (Some(parent), Some(kept)) = (cause.goes_on_from(), resolve(&history, from))
                && self.tree_still_theirs(&history, parent, &kept)?
            {
                before = Some(parent);
            }
        }
        Ok(None)
    }

    /// The scout's own words in this attempt, if it came to an end with some.
    fn reported(&self, attempt: AttemptId) -> Result<Option<String>> {
        let mut since = attempt.born();
        loop {
            let page = self.store.read_from(since, RUNGS_PAGE)?;
            let Some(last) = page.last() else {
                return Ok(None);
            };
            since = last.seq;
            for logged in page {
                match logged.event {
                    Event::ClaimRecorded { attempt: of, claim }
                        if of == attempt
                            && claim.by == Head::Recon.to_string()
                            && !claim.text.trim().is_empty() =>
                    {
                        return Ok(Some(claim.text));
                    }
                    Event::AttemptEnded { attempt: of, .. } if of == attempt => return Ok(None),
                    _ => {}
                }
            }
        }
    }

    /// The files that were read in an attempt so far, each once.
    fn looked_at(&self, attempt: AttemptId) -> Result<Vec<String>> {
        let mut since = attempt.born();
        let mut files: Vec<String> = Vec::new();
        loop {
            let page = self.store.read_from(since, RUNGS_PAGE)?;
            let Some(last) = page.last() else {
                return Ok(files);
            };
            since = last.seq;
            for logged in page {
                let Event::ToolCallEnded {
                    attempt: of,
                    tool,
                    output: Some(output),
                    ..
                } = logged.event
                else {
                    continue;
                };
                // `src/lib.rs lines 1-40 of 120`, and then the lines.
                let named = output.as_str().lines().next();
                let named = named.and_then(|l| l.rsplit_once(" lines "));
                if let Some((file, _)) = named
                    && of == attempt
                    && tool == "read_file"
                    && !files.iter().any(|f| f == file)
                {
                    files.push(file.to_owned());
                }
            }
        }
    }

    fn words<'w>(&'w self, refused: Option<&'w brief::Refusal>) -> brief::Words<'w> {
        brief::Words {
            order: self.ordered.as_deref(),
            redirect: self.redirect.as_deref(),
            review: self.review.as_deref(),
            refused,
        }
    }

    /// Keep what an attempt left on the disk when the program ended under it.
    ///
    /// Every way out of an attempt closes its worktree, so one that is still
    /// open here belongs to an attempt that had no way out. What was written in
    /// it becomes a checkpoint, which the next attempt goes on from, and the
    /// folder goes: it has the name the next attempt's would get.
    fn rescue(&mut self, row: &TaskRow) -> Result<()> {
        let mut open: Vec<(String, String)> = Vec::new();
        for logged in self.store.task_history(row.id)? {
            match logged.event {
                Event::WorktreeOpened { path, sha, .. } => open.push((path, sha)),
                Event::WorktreeClosed { path, .. } => open.retain(|(have, _)| *have != path),
                _ => {}
            }
        }
        for (path, sha) in open {
            let folder = PathBuf::from(&path);
            let Ok(sha) = Sha::parse(&sha) else { continue };
            if !folder.join(".git").exists() {
                continue;
            }
            let worktree = self.repo.adopt_worktree(&folder, &sha);
            let kept = self.checkpoint_worktree(row, &worktree)?;
            self.store.append(Event::Note {
                text: format!(
                    "the program ended while {} was being worked on; what was written is kept at {}",
                    row.id,
                    kept.sha.short()
                ),
            })?;
            self.close_worktree(row.id, worktree)?;
        }
        Ok(())
    }

    /// Where the work under this attempt began: the tree the operator's checkout
    /// was at, before the first of the attempts this one goes on from.
    ///
    /// With `owed_only` it walks back through attempts whose work is still owed a
    /// measurement, and stops at the first that is not. That is the range the
    /// structural rung measures: a retry of a *finished* attempt still has to
    /// change something. Two kinds are owed one. An attempt that was cut short
    /// was never measured. And when the crew asked the operator and got an
    /// answer, the answer may well be that the work is right as it is; until
    /// 2027-01-01 such a task could not be finished by anybody, because the next
    /// attempt changed nothing. Work that had passed and that the operator sent
    /// back is not in here: they asked for a change, and no change is no answer.
    /// Work that went back for a reviewer is: a finding can be wrong.
    fn began(&self, task: TaskId, cause: &Cause, opening: &Kept, owed_only: bool) -> Result<Sha> {
        let history = self.store.task_history(task)?;
        let mut at = opening.sha.clone();
        let mut cause = cause.clone();
        while let Some(parent) = cause.goes_on_from() {
            let answered = matches!(cause, Cause::Edit { .. } | Cause::Close { .. });
            let reviewed = for_a_reviewer(&history, &cause);
            let owed = history.iter().any(|logged| {
                matches!(&logged.event, Event::AttemptEnded { attempt, outcome, .. }
                    if *attempt == parent
                        && (reviewed
                            || outcome.was_cut_short()
                            || (answered && *outcome != AttemptOutcome::Success)))
            });
            if owed_only && !owed {
                break;
            }
            let Some((earlier, from)) = start_of(&history, parent) else {
                break;
            };
            let Some(kept) = resolve(&history, from) else {
                break;
            };
            at = kept.sha;
            cause = earlier;
        }
        Ok(at)
    }

    /// How many attempts this task has had, counted from the log.
    ///
    /// ⚠ A count, not a budget. `AttemptStarted` is written once per attempt
    /// and is never mutated (ADR-0004), so this cannot drift the way v1's four
    /// retry mechanisms did — each of which mutated the row it retried, which is
    /// why *what did the previous attempt do* is unanswerable there (F150).
    fn attempts_so_far(&self, task: TaskId) -> Result<u32> {
        let n = self
            .store
            .task_history(task)?
            .into_iter()
            .filter(|l| matches!(l.event, Event::AttemptStarted { .. }))
            .count();
        Ok(u32::try_from(n).unwrap_or(u32::MAX))
    }

    /// The checkpoint this attempt's [`Cause`] forks from, if it forks from one.
    ///
    /// 🚨 **Exhaustive on `Cause`, because the four parented causes do not all
    /// want the same tree.** A retry, an edit and a rescope continue work — they
    /// open where the attempt they name *stopped*. A replay re-runs one, so it
    /// opens where that attempt *started*; a replay from the finished tree
    /// replays nothing. `Fresh` forks from no attempt and gets the operator's
    /// checkout, which is what `abcc run` relies on — it dispatches
    /// `Cause::Fresh` for every attempt it makes, including on a task with a
    /// history.
    ///
    /// ⚠ **`None` is also the answer when the named attempt left no checkpoint
    /// to fork from**, and the caller then falls back to the operator's
    /// checkout. That fallback is not invented here — `abcc take`'s `cut` has had
    /// exactly it since the operator's verbs shipped — but it is deliberately
    /// narrow, because *silently opening on the checkout* is F701 itself. A
    /// checkpoint the log records and cannot produce is
    /// [`DriveError::Lineage`] rather than a quiet fresh start.
    ///
    /// ⚠ The obvious way to have no checkpoint — [`Keep::Nothing`], the
    /// operator's `kill` — cannot actually reach here, because that landing is
    /// `Aborted` and a terminal task admits no command at all. What reaches it is
    /// a `Cause` naming an attempt this task's history does not have.
    fn fork_point(&self, task: TaskId, cause: &Cause) -> Result<Option<Forked>> {
        let Some(parent) = cause.parent() else {
            return Ok(None);
        };
        let history = self.store.task_history(task)?;
        // ⚠ `continues` is not `Some(parent)` for every parented cause, and that
        // is the whole point of the pairing: a replay stands on the tree its
        // parent *started* from, so it continues nothing.
        let (wanted, continues) = match cause {
            // Unreachable — `parent()` just answered `Some` — and stated rather
            // than asserted.
            Cause::Fresh => return Ok(None),
            // 🚨 **The task's *latest* checkpoint, not the parent attempt's own,
            // and the difference is the operator.** `abcc release` snapshots what
            // the operator did in a taken-over worktree (`hand_back`, `when =
            // "operator"`) and that snapshot lands *after* the attempt's
            // `AttemptEnded` — so a retry dispatched through take-and-hand-back,
            // which is the only route a refused task has back onto the board,
            // would throw the operator's own edits away. That is the same class
            // of loss as F701 and a worse one, because the work discarded is a
            // person's. This is `abcc take`'s rule, `last_checkpoint`, so the two
            // verbs continue one tree.
            Cause::Retry { .. }
            | Cause::Edit { .. }
            | Cause::Review { .. }
            | Cause::Close { .. }
            | Cause::Rescope { .. } => (last_checkpoint(&history), Some(parent)),
            Cause::Replay { .. } => (opening_checkpoint(&history, parent), None),
        };
        let Some(at) = wanted else {
            return Ok(None);
        };
        let kept = resolve(&history, at).ok_or(DriveError::Lineage {
            task,
            attempt: parent,
            at,
            why: "no checkpoint was recorded there, or its sha will not parse",
        })?;
        // 🚨 **Whether this tree is still the one `parent` left is a question
        // about the TREE, and it is asked of git.**
        //
        // ⚠ It used to be asked of the checkpoint *id* — `is the latest
        // checkpoint the one that attempt closed on` — and that was wrong in the
        // one case it exists for. `abcc take` + `abcc release` is the only route
        // a refused task has back onto the board (F703), `hand_back` always
        // writes a checkpoint, and an operator who looked at the tree and
        // changed nothing still moved the id. So the id said *somebody has been
        // in here* where the truth was *nothing has changed*, and F700's
        // paragraph was suppressed on exactly the path that reaches it. **An
        // identity is not content** — the third time that has been the answer on
        // this feature (F704).
        let continues = match continues {
            Some(parent) if self.tree_still_theirs(&history, parent, &kept)? => Some(parent),
            _ => None,
        };
        Ok(Some(Forked {
            at: kept,
            continues,
        }))
    }

    /// Whether `kept` holds the same tree `parent` left behind — so that a
    /// sentence about what a rung said of that tree is still a true sentence
    /// about this one.
    fn tree_still_theirs(
        &self,
        history: &[Logged],
        parent: AttemptId,
        kept: &Kept,
    ) -> Result<bool> {
        let Some(theirs) = closing_checkpoint(history, parent).and_then(|id| resolve(history, id))
        else {
            return Ok(false);
        };
        // ⚠ `changed_between` is the structural rung's own primitive, deliberately:
        // *did anything the repository tracks move* is one question and it should
        // not have two answers in one workspace.
        Ok(self
            .repo
            .changed_between(&theirs.sha, &kept.sha)?
            .is_empty())
    }

    /// What a deterministic rung already said about the tree underneath this
    /// attempt.
    ///
    /// 🚨 **F700: a gate refusal used to reach a person and never a model.**
    /// `brief::refused` puts the rung and the check's own output into
    /// [`Event::OperatorPrompted`], and the only readers of that event anywhere
    /// in the workspace are `abcc-tui`, `replay` and `fun` — none of which builds
    /// a model body. So the retry the same ending *recommends* was dispatched
    /// with a brief byte-identical to the fresh attempt's: it was told the task
    /// and never told that a deterministic check had already refused this exact
    /// work, or which one, or what it said.
    ///
    /// 🚨 **This asks the LADDER and not the attempt's ending, and the first arm
    /// is why.** It shipped reading `AttemptOutcome::Refused` off
    /// [`Event::AttemptEnded`] — the easy read, already in `task_history` — and
    /// **it fired zero times in nine attempts.** `a9292` and `a9480` each left a
    /// tree the veto rung had refused with `exit 1 — the tree does not build`,
    /// E0004, the compiler printing the exact missing arm; both *ended*
    /// `Uncertain/BudgetExhausted`, because what ran out was the model's rounds.
    /// Their retries inherited those broken trees, were told nothing, read a few
    /// files and stopped. **`AttemptOutcome` is about the conversation and the
    /// ladder is about the tree** — this crate's own rule, one function over, in
    /// [`ending`]. Keying a sentence about a tree to how a conversation ended was
    /// the defect.
    ///
    /// ⚠ **`Rung::Structural` is excluded, and that is the same distinction
    /// again.** Its refusal — *the attempt changed no file the repository tracks*
    /// — is a fact about an **attempt**, not a defect in a tree; every other rung
    /// runs a checker *on the tree*. Telling a retry that a check refused the
    /// tree because its predecessor did nothing would be true of the predecessor
    /// and useless to it.
    ///
    /// ⚠ **It reads the attempt the tree came from and not "the last attempt"**,
    /// which are different questions the moment a task has a rescope or a
    /// takeover in its history — and answering the easy one would be a sentence
    /// about a tree the model is not looking at.
    ///
    /// ⚠ `Event::RungRecorded` carries no `task`, so it is **not** in
    /// `Store::task_history` and this pages `Store::read_from` across the
    /// parent's own span instead. Nothing new is written for it either way.
    fn refusal_under(&self, task: TaskId, opened: &Opened) -> Result<Option<brief::Refusal>> {
        let Some(under) = opened.continues else {
            return Ok(None);
        };
        let mut since = under.born();
        loop {
            let page = self.store.read_from(since, RUNGS_PAGE)?;
            let Some(last) = page.last() else {
                return Ok(None);
            };
            since = last.seq;
            for logged in page {
                match logged.event {
                    Event::RungRecorded { attempt, outcome }
                        if attempt == under && outcome.rung() != Rung::Structural.name() =>
                    {
                        // It did not pass, or it didn't even compile: that is no
                        // measurement, and the work's own fault all the same.
                        let Some(detail) = outcome.fault() else {
                            continue;
                        };
                        return Ok(Some(brief::Refusal {
                            rung: outcome.rung().to_owned(),
                            detail: detail.to_owned(),
                            before: self.failed_before(task, outcome.rung(), &opened.began)?,
                        }));
                    }
                    // The span ends here, and a rung is never recorded after it.
                    Event::AttemptEnded { attempt, .. } if attempt == under => return Ok(None),
                    _ => {}
                }
            }
        }
    }

    /// Open the attempt's tree — **at the checkpoint its cause forked from**,
    /// or at a fresh snapshot of the operator's checkout when it forked from
    /// nothing — and open the tool layer over it.
    ///
    /// 🚨 **F701: this used to snapshot the operator's checkout unconditionally,
    /// and `Cause` was never consulted.** Seven attempts across the five-sortie
    /// arm took seven distinct opening checkpoints that all named **one tree**
    /// (`9088b222`), a retry of an attempt that left three changed files among
    /// them: every retry threw its parent's work away and started again. Seven
    /// places in three crates said otherwise — `brief::redirected` and its doc
    /// comment, [`abcc_core::event::Control::Redirect`],
    /// [`abcc_core::task::Command::Resume`], [`abcc_core::seq::AttemptId`], the
    /// fleet's `Held::Asked` arm, and `CLAUDE.md`'s *retry, edit, re-route and
    /// replay are all one operation — fork from a checkpoint with a `Cause`*.
    /// **All seven agreed with each other and none of them agreed with this
    /// function** (F702), which is why nothing caught it: there was no witness
    /// outside the prose. The operator's ruling of 2026-09-11 is that the prose
    /// was right and the code was wrong.
    ///
    /// ⚠ **The opening checkpoint is the parent's own, reused rather than
    /// re-taken.** `checkpoint_from` on [`Event::AttemptStarted`] then names a
    /// real ancestor instead of a fresh snapshot that happens to hold the same
    /// tree, so lineage is a fact on the log rather than a coincidence — and the
    /// gate's diff becomes *what this attempt changed* rather than *what the
    /// chain changed*. That second consequence is load-bearing: without it a
    /// retry that inherited a green tree and did nothing at all would pass
    /// [`abcc_gate::Rung::Structural`] — whose whole job is refusing an
    /// unchanged tree — and land `Accomplished` having done no work.
    fn open_workspace(&mut self, row: &TaskRow, cause: &Cause, watch: Watch) -> Result<Opened> {
        let forked = self.fork_point(row.id, cause)?;
        let continues = forked.as_ref().and_then(|f| f.continues);
        let (taken, measured_from, began) = if let Some(forked) = forked {
            let measured_from = self.began(row.id, cause, &forked.at, true)?;
            let began = self.began(row.id, cause, &forked.at, false)?;
            (forked.at, measured_from, began)
        } else {
            let taken = match self.store.base(row.id)? {
                Base::Work(before) => self.stand_on(row, before)?,
                Base::Checkout | Base::Waits(_) => self.checkpoint(row, "before")?,
            };
            let sha = taken.sha.clone();
            (taken, sha.clone(), sha)
        };

        fs::create_dir_all(&self.worktrees).map_err(|source| DriveError::Io {
            what: "creating the worktree directory",
            source,
        })?;
        let path = self
            .worktrees
            .join(format!("{}-{}", row.id, taken.id.born()));
        let worktree = self.repo.open_worktree(&path, &taken.sha)?;
        self.store.append(Event::WorktreeOpened {
            task: row.id,
            path: path.display().to_string(),
            sha: taken.sha.to_string(),
        })?;

        let mut workspace = Workspace::open(worktree.path())
            .map_err(|source| DriveError::Io {
                what: "opening the attempt's workspace",
                source,
            })?
            // The operator's urgent verb reaches a running tool child through
            // this, which is the whole of `shared_child`'s justification and was
            // measured at 4 ms to the child (F491).
            .watching(watch.clone());
        if let Some(toolchain) = self.toolchain {
            workspace = workspace.with_toolchain(toolchain);
        }
        if let Some(permit) = &self.permit {
            workspace = workspace.asking(Arc::clone(permit));
        }

        Ok(Opened {
            opening: taken,
            measured_from,
            began,
            continues,
            worktree,
            workspace,
            watch,
        })
    }

    /// Start from what the task before this one left. It is taken down as a
    /// checkpoint of this task, so that its own history says where it began.
    fn stand_on(&mut self, row: &TaskRow, before: TaskId) -> Result<Kept> {
        let history = self.store.task_history(before)?;
        let sha = last_checkpoint(&history)
            .and_then(|at| resolve(&history, at))
            .ok_or(DriveError::NothingLeft(before))?
            .sha;
        let git_ref = checkpoint_ref(&row.mission.to_string(), self.store.head()?.get());
        self.repo.hold(&git_ref, &sha)?;
        let logged = self.store.append(Event::CheckpointTaken {
            task: row.id,
            sha: sha.to_string(),
            git_ref,
        })?;
        Ok(Kept {
            id: CheckpointId::at(logged.seq),
            sha,
        })
    }

    /// One phase: enter it on the log, **put the brief the model is about to be
    /// shown on the log beside it**, run the turn loop, and insist that every
    /// event the loop produced actually landed.
    ///
    /// 🚨 **F708: the brief arrives as text and the [`Body`] is built
    /// here, and that is what makes the record honest.** Every phase in this
    /// workspace opens with exactly one user message — but nothing inside this
    /// function could tell an opening body from a used one, so a record of
    /// *whatever body it was handed* would have been true of the argument rather
    /// than of the prompt. Built here, the text logged and the text sent are one
    /// expression, and there is no way around it: this is the only caller of
    /// [`TurnLoop::run`] in the workspace.
    ///
    /// 🚨 **Scrubbed once, for both sinks** (ADR-0014 §5). The boundary
    /// is one place and this is the second thing to reach it, the first being
    /// every tool result the loop collects. A record of a prompt that is not the
    /// prompt is exactly the failure [`Event::BriefRecorded`] exists to end, so
    /// the scrub happens before either sink and both take its output.
    fn phase(
        &mut self,
        call: Call<'_>,
        brief: String,
        control: &mut ControlPoint,
    ) -> Result<PhaseEnded> {
        let Call {
            attempt,
            phase,
            head,
            tools,
            schema,
        } = call;
        self.store
            .append(Event::AttemptPhaseEntered { attempt, phase })?;

        let brief = self.secrets.scrub(brief);
        // The class and the count and never the value, which is `turn.rs`'s rule
        // at the same boundary one sink over: a note quoting what it removed
        // would put the secret back on the log one field to the left.
        let note = brief.note();
        let mut body = Body::opening(brief.text.as_str());
        self.store.append(Event::BriefRecorded {
            attempt,
            text: brief.text,
        })?;
        if let Some(text) = note {
            self.store.append(Event::Note { text })?;
        }

        let provider = self.provider;
        let model = self.model.clone();
        let limits = match head {
            Head::Builders => self.limits,
            _ => reads(self.limits),
        };
        let ceiling = self.ceiling;
        let secrets = self.secrets.clone();

        let mut journal = StoreJournal::new(self.store);
        // 🚨 `None` for the two phases whose artifact is prose an operator
        // reads, and [`judge::REVIEW`] for the one whose artifact has a declared
        // shape. Schema-constrained decoding works and the donor uses it nowhere
        // (W1 F86); what it buys here is that a finding without something
        // runnable in it is unrepresentable rather than discouraged — and what
        // it costs is 2.8x the decode and a token cap that has already eaten 17
        // of 57 calls (ADR-0008).
        let ended = TurnLoop::new(provider, tools, model)
            .limits(limits)
            .ceiling(ceiling)
            .secrets(secrets)
            .run(head, attempt, schema, &mut body, control, &mut journal);
        journal.into_result()?;
        Ok(ended)
    }

    /// End the attempt and put the task where its ending implies.
    fn land(
        &mut self,
        row: &TaskRow,
        attempt: AttemptId,
        opened: Opened,
        worked: Worked<'_>,
        control: &mut ControlPoint,
    ) -> Result<Landed> {
        let task = row.id;
        let last = worked.last();

        // Rule 4: the verb is acknowledged before anything acts on it.
        if let PhaseEnded::Stopped { stop, .. } = last {
            self.store.append(Event::ControlApplied {
                task,
                control: stop.control.clone(),
            })?;
        }

        let keep = keep_for(last);
        let kept = match &keep {
            // 🚨 The only verb that keeps nothing. Everything else snapshots
            // first: 0.16 s (F490) against a tree nobody can look at afterwards.
            Keep::Nothing => None,
            Keep::AtCheckpoint | Keep::AndFork { .. } => {
                Some(self.checkpoint_worktree(row, &opened.worktree)?)
            }
        };

        // 🚨 **The gate runs here and it cannot run anywhere else.** It needs the
        // closing snapshot to exist — a measurement is stamped with the sha it
        // was taken at (ADR-0009 §6) — and it needs the worktree to still be
        // there, because that is the tree the checkers run in and the operator's
        // checkout must never be the thing a rung compiles.
        let mut gate = match (kept.as_ref(), last) {
            // 🚨🚨 **F655: `Unmeasured` is here because the tree does not care
            // why the model stopped talking.** This arm used to be `Answered`
            // alone, and the comment beside it — *an attempt that ended in an
            // absence has nothing to measure* — folded two different absences
            // into one word. `SaidNothing` really is nothing to measure;
            // `BudgetExhausted` and `TruncatedAtCap` are *the model was still
            // working when the clock ran out*, and DEBUG-P4 measured what that
            // costs: across five sorties on one subject, **six of ten attempts
            // changed the tree and the gate was asked about one**, while one of
            // the five it skipped passed all 544 tests when rebuilt by hand
            // (`a5878`, F656).
            //
            // ⚠ **One, not two**, and the slip is worth keeping because it is
            // the easy one: DEBUG-P4 §6 has *two* trees at 544 passed, and the
            // other is `a5738` — the one tree the gate WAS asked about. Two
            // passed; one of the skipped ones did.
            //
            // ⚠ **It cannot cost a cold build on an unchanged tree**, which is
            // the objection this arm has to answer. It does not, and not by a
            // check written here: [`Gate::measure`] runs [`Rung::Structural`]
            // first, that rung *owns* the empty diff, and a refusal breaks the
            // walk — so an attempt that wrote nothing pays 0.024 s and never
            // reaches the acceptance command. Asking the ladder rather than
            // re-deriving *did anything change* is deliberate: `rung.rs` is
            // explicit that a second copy of that rule is a second thing that
            // can drift from the first.
            //
            // 🚨 **And since 2026-09-11 it promotes as well as measures.** F655
            // left that open on purpose — whether a gate-green tree the model
            // never declared finished may be `Accomplished` is a question about
            // who is allowed to stop, and it was not this arm's to answer. The
            // operator answered it: [`ending`] now reads `Headline::Green` under
            // `Unmeasured` too, so a `BudgetExhausted` attempt over a tree every
            // declared rung passed lands `Accomplished` rather than `Uncertain`
            // with its rungs sitting unread on the log.
            (Some(closing), PhaseEnded::Answered { .. } | PhaseEnded::Unmeasured { .. }) => {
                Some(self.gate(task, attempt, &opened, closing)?)
            }
            // An attempt the operator stopped is not ours to judge — and that is
            // now the *only* way here, because `keep_for` hands `Keep::Nothing`
            // to a stop and to nothing else.
            _ => None,
        };

        // 🚨 **The Judge runs here, and nothing below reads what it said.** It
        // needs the worktree alive for the diff and the measurements to already
        // exist, which puts it in exactly one place; and `ending` a few lines
        // down is computed from `last` and `gate.headline`, both of which are
        // already fixed by the time this is called. `Report::note` adds a
        // `Claim` and a `Claim` is not an `Outcome`, so this call cannot move
        // the attempt however it goes.
        //
        // ⚠ **F655 widened the gate and deliberately did not widen this.** The
        // Judge is a model call — a minute and a few thousand tokens — and it
        // decides nothing by construction, so running it on every attempt that
        // ran out of rounds would buy prose at the price of the thing the round
        // budget was already short of. The measurement is what was missing; the
        // review was not.
        // ⚠ Read before the match because the guard below may not reborrow the
        // `&mut` it binds. [`Headline::is_pass`] is the workspace's only
        // producer of a `bool`, and it is `matches!(Green)` — the same question
        // [`ending`] asks by pattern a few lines down, asked through the one
        // function that exists to answer it.
        let green = gate.as_ref().is_some_and(|m| m.headline.is_pass());
        let earned = worked.coded() && !self.nobody_corrected(last, &opened, kept.as_ref())?;
        let judged = match (gate.as_mut(), kept.as_ref(), last) {
            (Some(measured), Some(closing), PhaseEnded::Answered { .. }) => {
                self.judge(row, attempt, &opened, closing, measured, control)?
            }
            // 🚨🚨 **An ending the model never chose, over a tree every declared
            // rung passed, is about to be called `Accomplished` — and that is
            // the one place the cost argument above stops applying.**
            //
            // Measured live on `a8327`, the first attempt of this subject ever
            // to land: the Change phase exhausted its nudges and ended
            // [`Why::SaidNothing`], all four rungs came back green, and the
            // operator's ruling promoted it. The log recorded *the Judge was not
            // asked: the model never said the change was finished* — on a task
            // going **terminal**. The diff bypassed the file the task named and
            // nothing was ever going to say so, because the acceptance rung runs
            // the suite and no test covers a flag nobody had added yet.
            //
            // ⚠ **The Judge does not need the model to have spoken**, which is
            // what makes this cheap rather than a compromise: [`judge::Dossier`]
            // holds the task, the diff and the rungs and deliberately holds no
            // completion report (F280–F282 — the author's prose measured
            // *subtractive*, 0 of 3). The dossier for a silent ending is the
            // same dossier.
            //
            // ⚠ It still decides nothing. `Report::note` attaches a `Claim`,
            // [`ending`] is computed from `last` and `gate.headline`, and a
            // review that times out or says nothing leaves this `Accomplished`.
            // What it buys is that the tree a person will never be asked about
            // has been read by something.
            (Some(measured), Some(closing), PhaseEnded::Unmeasured { .. }) if green && earned => {
                self.judge(row, attempt, &opened, closing, measured, control)?
            }
            // ⚠ Stated rather than omitted, like every other absence here — a
            // gate with rungs on it and no review beside them should say which
            // of the two was skipped and why, rather than leave an operator to
            // infer it from a gap.
            (Some(_), Some(_), _) => self.not_asked(
                "the model never said the change was finished and the ladder did not come back \
                 green, so there is a measurement to read, no completed change to review, and \
                 nothing going terminal that a review would be the last word on",
            )?,
            _ => None,
        };

        self.close_worktree(task, opened.worktree)?;

        // A fact about the log, not a budget: how many attempts this task has
        // had, the one that just ended included. The *policy* — how many it may
        // have — is the fleet's and is not read here.
        let spent = self.attempts_so_far(task)?;
        let ending = ending(
            last,
            earned,
            attempt,
            kept.as_ref(),
            gate.as_ref(),
            self.retry_available,
            spent,
        );
        self.store.append(Event::AttemptEnded {
            task,
            attempt,
            outcome: ending.outcome.clone(),
        })?;

        let state = self.put(task, attempt, ending.landing)?;

        Ok(Landed {
            attempt,
            outcome: ending.outcome,
            state,
            localize: worked.first().report().clone(),
            scouted: !matches!(worked, Worked::Coder(_)),
            change: worked.after_the_scout().map(|c| c.report().clone()),
            kept: kept.map(|k| k.sha.to_string()),
            gate,
            next: ending.next,
            judge: judged,
        })
    }

    /// Put the task where the ending of its attempt implies.
    fn put(&mut self, task: TaskId, attempt: AttemptId, landing: Landing) -> Result<TaskState> {
        match landing {
            Landing::Accomplished => self.command(task, Command::Accomplish { attempt }),
            Landing::HandToOperator { question } => {
                let asked = self.store.append(Event::OperatorPrompted {
                    task,
                    attempt,
                    question,
                })?;
                self.command(
                    task,
                    Command::RequestOrders {
                        attempt,
                        prompt: PromptId::at(asked.seq),
                    },
                )
            }
            Landing::Failed => self.command(task, Command::Fail { attempt }),
            Landing::Requeue { of } => self.command(
                task,
                Command::Requeue {
                    why: RequeueReason::AttemptRetryable { of },
                },
            ),
            Landing::Hold { checkpoint } => self.command(task, Command::Hold { checkpoint }),
            Landing::Abort => self.command(
                task,
                Command::Abort {
                    reason: AbortReason::Operator {
                        by: OPERATOR.to_owned(),
                    },
                },
            ),
        }
    }

    /// Whether a reviewer's finding went back and came to nothing: the coder lost
    /// itself and had changed nothing so far. The work from before is as green as
    /// it was, and that says nothing about the finding. A coder that answers may
    /// well say that the reviewer was wrong.
    fn nobody_corrected(
        &self,
        last: &PhaseEnded,
        opened: &Opened,
        kept: Option<&Kept>,
    ) -> Result<bool> {
        let (true, PhaseEnded::Unmeasured { .. }, Some(kept)) = (self.review.is_some(), last, kept)
        else {
            return Ok(false);
        };
        let changed = self.repo.changed_between(&opened.opening.sha, &kept.sha)?;
        Ok(changed.is_empty())
    }

    /// Walk the deterministic ladder over the attempt's own snapshot pair, and
    /// put every rung on the log.
    ///
    /// ADR-0009 §7: **every rung, measured or not, is an event.** That is what
    /// makes the report a projection of the log rather than a second source of
    /// truth, and it is why this writes `RungRecorded` for the absences too — a
    /// rung that could not run is the fact an operator most needs and the one a
    /// gate is most tempted to drop.
    ///
    /// ⚠ The gate watches the control point, so an operator's `Halt` reaches a
    /// running cold build instead of waiting it out. A ten-minute rung with no
    /// stop verb would be the one place in the system where the console goes
    /// deaf.
    /// Take the worktree down and say on the log which way it went.
    ///
    /// ⚠ **A worktree that will not go is worth saying out loud and is not
    /// worth failing an attempt over** — the work is already in the checkpoint
    /// by the time this runs. `close` prunes even when the remove fails, so the
    /// metadata does not accumulate the way BCF's does (F325).
    ///
    /// It is a method rather than a block in [`Driver::land`] because clippy's
    /// `too_many_lines` refused that function once the Judge grew an arm, and of
    /// everything in there this is the part that is about one thing.
    fn close_worktree(&mut self, task: TaskId, worktree: Worktree) -> Result<()> {
        let path = worktree.path().display().to_string();
        match worktree.close() {
            Ok(()) => {
                self.store.append(Event::WorktreeClosed { task, path })?;
            }
            Err(e) => {
                self.store.append(Event::Note {
                    text: format!("the worktree at {path} would not close: {e}"),
                })?;
            }
        }
        Ok(())
    }

    fn gate(
        &mut self,
        task: TaskId,
        attempt: AttemptId,
        opened: &Opened,
        closing: &Kept,
    ) -> Result<Measured> {
        // 🚨 `Repo::open` on the *worktree*, for `checkpoint_worktree`'s reason:
        // it shares the git directory, so both snapshot shas resolve, and every
        // path the gate touches is inside the attempt's own tree.
        let inner = Repo::open(opened.worktree.path())?;
        let mut gate = Gate::open(&inner, opened.worktree.path())
            .watching(opened.watch.clone())
            .secrets(self.secrets.clone());
        if let Some(toolchain) = self.toolchain {
            gate = gate.with_toolchain(toolchain);
        }
        let mut measured = gate.measure(&opened.measured_from, &closing.sha);

        for outcome in measured.report.outcomes() {
            self.store.append(Event::RungRecorded {
                attempt,
                outcome: outcome.clone(),
            })?;
        }
        let refused = measured.report.outcomes().iter().find_map(|o| {
            let rung = [Rung::Acceptance, Rung::Standard]
                .into_iter()
                .find(|r| r.name() == o.rung())?;
            o.fault().map(|_| rung)
        });
        if let Some(rung) = refused {
            self.check_before(task, attempt, opened, &gate, rung)?;
            measured.failed_before = self.failed_before(task, rung.name(), &opened.began)?;
        }
        Ok(measured)
    }

    /// Run a check that refused the work over the tree from before the work, once.
    ///
    /// 2027-01-01: a repository pins no compiler, a newer one came, and its
    /// linter refuses 43 places that nobody touched. Until then the crew was told
    /// to *fix what it names before anything else*, and the operator that the work
    /// was refused.
    ///
    /// The attempt's own tree is used for it, because everything is built there.
    /// Its work is in the closing snapshot, and nothing reads the tree after this.
    fn check_before(
        &mut self,
        task: TaskId,
        attempt: AttemptId,
        opened: &Opened,
        gate: &Gate<'_>,
        rung: Rung,
    ) -> Result<()> {
        let sha = opened.began.to_string();
        // One that was stopped or took too long has not answered.
        let known = self.store.task_history(task)?.into_iter().any(|logged| {
            matches!(logged.event, Event::CheckedBefore { sha: at, outcome, .. }
                if at == sha
                    && outcome.rung() == rung.name()
                    && (outcome.fault().is_some() || matches!(outcome, Outcome::Measured(_))))
        });
        if known {
            return Ok(());
        }
        let event = match opened.worktree.back_to(&opened.began) {
            Ok(()) => Event::CheckedBefore {
                task,
                attempt,
                sha,
                outcome: gate.one(rung, &opened.began),
            },
            Err(e) => Event::Note {
                text: format!("{attempt} the tree from before the work could not be checked: {e}"),
            },
        };
        self.store.append(event)?;
        Ok(())
    }

    /// What a check said about the tree from before the work, where it failed
    /// there too.
    fn failed_before(&self, task: TaskId, rung: &str, began: &Sha) -> Result<Option<String>> {
        let history = self.store.task_history(task)?;
        Ok(history
            .into_iter()
            .rev()
            .find_map(|logged| match logged.event {
                Event::CheckedBefore { sha, outcome, .. }
                    if sha == began.as_str() && outcome.rung() == rung =>
                {
                    Some(outcome.fault().map(str::to_owned))
                }
                _ => None,
            })
            .flatten())
    }

    /// **A4 Judge: one model call, no tools, and it sees the measurements.**
    ///
    /// 🚨 **It cannot refuse, and not by discipline.** What it produces is an
    /// [`abcc_core::outcome::Claim`], attached with `Report::note`, which touches
    /// no `Outcome` and therefore no `Headline`; `AttemptPhase::may_refuse` is
    /// `!uses_model()`; and there is no function in this workspace that converts
    /// a `Claim` into an `Outcome`. There is nothing here to wire a vote into.
    ///
    /// 🚨 **And it cannot fail the attempt either**, which is the half that is
    /// easy to get wrong: every way this can go badly returns `Ok`, because the
    /// caller's `ending` was already decided by the ladder. A review that times
    /// out, fills the window or comes back malformed leaves the attempt exactly
    /// where the measurements put it.
    ///
    /// **Two things stop the call from being made at all**, and both are written
    /// on the log rather than passed over in silence:
    ///
    /// * **an empty diff** — the structural rung has already refused, and there
    ///   is nothing to review. It is not a saving invented here: on this
    ///   project's 25 logged attempts the structural rung refuses **16** (F518),
    ///   so this is the common case rather than the corner one.
    /// * **a diff over [`judge::MAX_PATCH_CHARS`]** — see that constant for why
    ///   it is not cut down to fit.
    fn judge(
        &mut self,
        row: &TaskRow,
        attempt: AttemptId,
        opened: &Opened,
        closing: &Kept,
        measured: &mut Measured,
        control: &mut ControlPoint,
    ) -> Result<Option<PhaseEnded>> {
        // 🚨 `Repo::open` on the worktree, for `Driver::gate`'s reason: it shares
        // the git directory, so both snapshot shas resolve there.
        let patch = Repo::open(opened.worktree.path()).and_then(|repo| {
            let nothing_new = repo
                .changed_between(&opened.measured_from, &closing.sha)?
                .is_empty();
            // The whole of the work, because that is what would land.
            Ok(if nothing_new {
                String::new()
            } else {
                repo.patch_between(&opened.began, &closing.sha)?
            })
        });
        let patch = match patch {
            Ok(patch) => patch,
            // ⚠ Not an error and not an attempt-level `Why`. Nothing about the
            // work is different because we could not produce a diff of it, and
            // the ladder has already measured the same pair.
            Err(e) => return self.not_asked(&format!("git would not produce the diff — {e}")),
        };
        if patch.trim().is_empty() {
            return self
                .not_asked("the two snapshots are identical, so there is no change to review");
        }
        if patch.len() > judge::MAX_PATCH_CHARS {
            return self.not_asked(&format!(
                "the diff is {} characters against a {}-character ceiling, and a review of \
                 part of a change is a review of a different change",
                patch.len(),
                judge::MAX_PATCH_CHARS
            ));
        }

        // 🚨 A **fresh body**, holding the task, the diff and the measurements —
        // and nothing either model wrote in prose. Same model, fresh call:
        // 11/12 reading the diff against 4/12 continuing the author's own
        // conversation, with five empty payloads (F282).
        let ended = self.phase(
            Call {
                attempt,
                phase: AttemptPhase::Judge,
                head: Head::Commandos,
                tools: &NoTools::for_head(Head::Commandos),
                schema: Some(judge::REVIEW),
            },
            judge::brief(&judge::Dossier {
                title: &row.title,
                prompt: &brief::judged_by(
                    &row.prompt,
                    self.ordered.as_deref(),
                    &said_since(self.store, row.id)?,
                ),
                patch: &patch,
                measured,
            }),
            control,
        )?;

        // The claim goes on the report and the report's headline was computed
        // before this ran. Nothing else is done with it here.
        if let PhaseEnded::Answered { text, .. } = &ended {
            measured.report.note(judge::read(text));
        }
        Ok(Some(ended))
    }

    /// Say on the log why the one call was not made, and hand back `None`.
    ///
    /// A phase that did not run and a phase that ran and found nothing are two
    /// different facts, and this is the first one. It is a `Note` rather than a
    /// `PhaseEnded` because the phase was never entered: writing
    /// `AttemptPhaseEntered` for a phase that did not happen would put a
    /// contradiction on a log whose whole value is that it does not have any.
    fn not_asked(&mut self, why: &str) -> Result<Option<PhaseEnded>> {
        self.store.append(Event::Note {
            text: format!("the Judge was not asked: {why}"),
        })?;
        Ok(None)
    }

    /// The closing snapshot, taken **in the worktree**.
    ///
    /// [`Repo::open`] asks `rev-parse --show-toplevel`, so it treats "this is a
    /// worktree" as the normal case — which under ADR-0007 it is — and the
    /// scratch index lands in the shared git directory, outside this working
    /// tree, which is what keeps `git add -A` from being asked to stage the file
    /// it is writing.
    fn checkpoint_worktree(&mut self, row: &TaskRow, worktree: &Worktree) -> Result<Kept> {
        let inner = Repo::open(worktree.path())?;
        self.snapshot(&inner, row, "after")
    }

    fn checkpoint(&mut self, row: &TaskRow, when: &str) -> Result<Kept> {
        let repo = self.repo.clone();
        self.snapshot(&repo, row, when)
    }

    fn snapshot(&mut self, repo: &Repo, row: &TaskRow, when: &str) -> Result<Kept> {
        snapshot(self.store, repo, row, when)
    }

    // -- the store, through one door ---------------------------------------

    fn row(&self, task: TaskId) -> Result<TaskRow> {
        self.store.task(task)?.ok_or(DriveError::NoSuchTask(task))
    }

    /// Send a lifecycle command and read back where it landed.
    ///
    /// The state comes from the projection rather than from the command, because
    /// [`TaskState::apply`] is the authority on where a command goes and a second
    /// copy of that table here is a second copy that can drift.
    fn command(&mut self, task: TaskId, command: Command) -> Result<TaskState> {
        let name = command.name();
        match self.store.apply(task, command)? {
            Applied::Moved(_) => Ok(self.row(task)?.state),
            Applied::Refused { refusal, .. } => Err(DriveError::Refused {
                command: name,
                refusal,
            }),
        }
    }
}

/// Who a stop is attributed to. One constant, because every verb on the control
/// channel came from the console and there is nobody else it could be.
const OPERATOR: &str = "operator";

/// Whether a scout came back without a report because it lost itself, and not
/// because nothing works. The coder has the whole task and can look for itself.
///
/// Until 2027-01-01 this ended the attempt, as *a second absence*. In 73 measured
/// tasks the scout came back with nothing three times, twice because it read the
/// same lines in a circle, and these were three of the five lost defects.
const fn lost_itself(why: &Why) -> bool {
    matches!(
        why,
        Why::BudgetExhausted { .. }
            | Why::TruncatedAtCap { .. }
            | Why::ReasoningRunaway { .. }
            | Why::SaidNothing { .. }
    )
}

/// How much log [`Driver::refusal_under`] reads at a time.
///
/// ⚠ A page size and **not a bound on the search** — it pages until it reaches
/// the parent's `AttemptEnded`, because an attempt's span is however long the
/// attempt was. The busiest attempt on this project's log spans ~250 events, so
/// one page is the common case and two is the worst seen.
const RUNGS_PAGE: usize = 512;

/// One phase's worth of arguments, in one place.
///
/// It is a struct because the list stopped fitting: the Gate milestone added the
/// schema, and a phase is now *which phase, whose head, what tools it may reach
/// and what shape its answer has to be* — four facts that have to agree with
/// each other, and a positional list of them is four chances to pass Recon's
/// head with Builders' tools.
#[derive(Clone, Copy)]
struct Call<'a> {
    attempt: AttemptId,
    phase: AttemptPhase,
    head: Head,
    tools: &'a dyn Tools,
    /// `None` for an artifact that is prose, [`judge::REVIEW`] for one with a
    /// declared shape. See [`Driver::phase`].
    schema: Option<Schema>,
}

/// Who had a turn in an attempt before it came to its end.
#[derive(Clone, Copy)]
enum Worked<'a> {
    /// The scout came to nothing, so nobody started on the change.
    Scout(&'a PhaseEnded),
    /// The scout, and the coder after it.
    Both(&'a PhaseEnded, &'a PhaseEnded),
    /// The coder alone: in a chat with the operator, or with a scout's report from
    /// before the work was cut short.
    Coder(&'a PhaseEnded),
}

impl<'a> Worked<'a> {
    fn first(self) -> &'a PhaseEnded {
        let (Worked::Scout(one) | Worked::Both(one, _) | Worked::Coder(one)) = self;
        one
    }

    fn last(self) -> &'a PhaseEnded {
        let (Worked::Scout(one) | Worked::Both(_, one) | Worked::Coder(one)) = self;
        one
    }

    fn after_the_scout(self) -> Option<&'a PhaseEnded> {
        match self {
            Worked::Both(_, coder) => Some(coder),
            Worked::Scout(_) | Worked::Coder(_) => None,
        }
    }

    fn coded(self) -> bool {
        !matches!(self, Worked::Scout(_))
    }
}

/// The settings of a unit that reads and reports: it doesn't think first, unless
/// the operator asked for that.
///
/// Measured on the champion, 2027-01-01, on twelve small changes, eight of them
/// with a planted fault. Without thinking the review found seven and accused no
/// good change, in four seconds each. With it a review of 180 lines thought for
/// 143 seconds, ran into the ceiling and said nothing at all, and a scout thought
/// for 144 seconds about three files.
fn reads(mut limits: Limits) -> Limits {
    limits.sampling.thinking = limits.sampling.thinking.or(Some(Thinking::Off));
    limits
}

/// Where an attempt forks from, and whose work is under it.
///
/// 🚨 **The two travel together on purpose.** A tree and *what happened to
/// produce it* are one fact, and F702 is what happens when they are two: a
/// sentence about the tree was built from one of them while the tree came from
/// the other, and the two disagreed for three milestones with nothing in a
/// position to notice.
struct Forked {
    at: Kept,
    /// The attempt whose finished work this tree carries. See
    /// [`Opened::continues`], which this becomes.
    continues: Option<AttemptId>,
}

/// The attempt's isolation, alive for as long as the attempt is.
struct Opened {
    /// 🚨 The whole opening snapshot and not only its id, because the gate's
    /// free rung is the diff between this sha and the closing one — and a
    /// `CheckpointId` is a position in the log, which git cannot diff.
    opening: Kept,
    /// Where the gate measures from: the opening snapshot, or an earlier one if
    /// this attempt goes on from one that was cut short. See [`Driver::began`].
    measured_from: Sha,
    /// Where the whole piece of work began. What lands is everything since then,
    /// so that is what the Judge reads.
    began: Sha,
    /// 🚨 **The attempt whose finished work is underneath this one**, when
    /// there is one. `None` when this attempt opened on the operator's checkout,
    /// and `None` for a [`Cause::Replay`] — a replay opens where the attempt it
    /// replays *started*, so nothing that attempt did is under here.
    ///
    /// ⚠ **It exists so that a brief cannot say something the tree does not**
    /// (F702). What the previous attempt was refused for is only worth telling a
    /// model that is standing on the tree that was refused, and reading *which
    /// attempt* from anywhere but here would be a second answer to a question
    /// this field already answers — which is the arrangement that let one false
    /// sentence sit in the model's context for three milestones.
    continues: Option<AttemptId>,
    worktree: Worktree,
    workspace: Workspace,
    /// The same watch the workspace got, kept so the gate's rungs are as
    /// stoppable as the tool children were. A cold build is the longest thing
    /// this system does, and it would be the one place an operator's verb goes
    /// unanswered.
    watch: Watch,
}

/// Why an attempt was started, and the checkpoint it opened on.
fn start_of(history: &[Logged], attempt: AttemptId) -> Option<(Cause, CheckpointId)> {
    history.iter().find_map(|logged| match &logged.event {
        Event::AttemptStarted {
            cause,
            checkpoint_from: Some(from),
            ..
        } if logged.seq == attempt.born() => Some((cause.clone(), *from)),
        _ => None,
    })
}

/// Whether this is about what a reviewer found, in the first try or a later one.
/// A reviewer can be wrong, and then the work is right as it is.
fn for_a_reviewer(history: &[Logged], cause: &Cause) -> bool {
    let mut cause = cause.clone();
    while let Cause::Retry { of } = cause {
        let Some((earlier, _)) = start_of(history, of) else {
            return false;
        };
        cause = earlier;
    }
    matches!(cause, Cause::Review { .. })
}

/// The most recent checkpoint this task has, whoever took it.
///
/// 🚨 **The same rule `abcc take`'s `cut` uses**, deliberately: the operator's
/// verb and the fleet's next attempt must continue one tree, or handing work back
/// loses it. It is *unbounded* on purpose — a checkpoint taken by `abcc release`
/// belongs to no attempt at all, and a span-bounded read would step over it.
fn last_checkpoint(history: &[Logged]) -> Option<CheckpointId> {
    history.iter().rev().find_map(|logged| match &logged.event {
        Event::CheckpointTaken { .. } => Some(CheckpointId::at(logged.seq)),
        _ => None,
    })
}

/// Everything the operator said about this task while it was worked on, the
/// oldest first.
pub(crate) fn said_since(store: &Store, task: TaskId) -> Result<Vec<String>> {
    let history = store.task_history(task)?.into_iter();
    Ok(history
        .filter_map(|logged| match logged.event {
            Event::ControlApplied {
                control: Control::Redirect { prompt },
                ..
            } => Some(prompt),
            _ => None,
        })
        .collect())
}

/// What the operator said before there was a task: the order this task came
/// out of, if it says more than the task does. A task that somebody added
/// under the same mission by hand came out of no order.
pub(crate) fn order_of(store: &Store, row: &TaskRow) -> Result<Option<String>> {
    let mission = row.mission;
    let mut since = mission.born();
    let mut log: Vec<Logged> = Vec::new();
    loop {
        let page = store.read_from(since, RUNGS_PAGE)?;
        let Some(last) = page.last() else { break };
        since = last.seq;
        let closed =
            |l: &Logged| matches!(&l.event, Event::OrderClosed { mission: m, .. } if *m == mission);
        let done = page.iter().any(closed);
        log.extend(page);
        // The order is the first thing in its mission, or there is none.
        let given =
            |l: &Logged| matches!(&l.event, Event::OrderGiven { mission: m, .. } if *m == mission);
        if done || !log.first().is_some_and(given) {
            break;
        }
    }
    let order = orders(&log).into_iter().find(|o| o.mission == mission);
    Ok(order.filter(|o| o.planned(&row.prompt)).map(|o| o.words()))
}

/// The last checkpoint taken **inside** `parent`'s span — the tree that attempt
/// left behind.
///
/// 🚨 The span is bounded rather than the history scanned to its end, because
/// `CheckpointTaken` carries a `task` and **no `attempt`** (see
/// [`Event::attempt`]): the only thing that says which attempt a checkpoint
/// belongs to is where it sits between that attempt's `AttemptStarted` and its
/// `AttemptEnded`. An unbounded *last checkpoint on this task* would answer with
/// the operator's, if `abcc take` had been anywhere near the task since.
///
/// ⚠ A parent's **opening** checkpoint is outside its own span on purpose: the
/// driver's order is snapshot → worktree → `AttemptStarted` (rule 2), so the
/// opening event has the smaller `seq` and this cannot return it by accident.
fn closing_checkpoint(history: &[Logged], parent: AttemptId) -> Option<CheckpointId> {
    let mut inside = false;
    let mut last = None;
    for logged in history {
        match &logged.event {
            Event::AttemptStarted { .. } if logged.seq == parent.born() => inside = true,
            Event::AttemptEnded { attempt, .. } if *attempt == parent => break,
            Event::CheckpointTaken { .. } if inside => last = Some(CheckpointId::at(logged.seq)),
            _ => {}
        }
    }
    last
}

/// The checkpoint `parent` opened on, read from the `AttemptStarted` that named
/// it. What a [`Cause::Replay`] re-runs from.
fn opening_checkpoint(history: &[Logged], parent: AttemptId) -> Option<CheckpointId> {
    history.iter().find_map(|logged| match &logged.event {
        Event::AttemptStarted {
            checkpoint_from, ..
        } if logged.seq == parent.born() => *checkpoint_from,
        _ => None,
    })
}

/// A [`CheckpointId`] back to the sha it names. The id **is** the position of the
/// event that recorded it (ADR-0005), so this is a lookup and never a search.
fn resolve(history: &[Logged], at: CheckpointId) -> Option<Kept> {
    history.iter().find_map(|logged| match &logged.event {
        Event::CheckpointTaken { sha, .. } if logged.seq == at.born() => {
            Sha::parse(sha).ok().map(|sha| Kept { id: at, sha })
        }
        _ => None,
    })
}

/// Snapshot `repo`, write it to a ref, and record it on the log.
///
/// 🚨 The ref name is disambiguated by the log head at the moment it is taken.
/// Every checkpoint appends this event, so two of them always have an event
/// between them and two names cannot collide — and the name then says *where in
/// the replay* the snapshot was taken, which under ADR-0005 is the same fact as
/// when.
///
/// 🚨 **It is a free function rather than a method because the driver is not the
/// only thing that takes checkpoints any more.** `abcc take` cuts the operator a
/// worktree and `abcc release` snapshots what they did in it, and both are a
/// second process with its own [`Store`] and no [`Driver`] at all. Two copies of
/// these six lines would be two places that could disagree about what a
/// checkpoint ref is called — and the ref name is the thing that stops
/// `git gc --prune=now` collecting the snapshot (F330), so a disagreement there
/// is work quietly lost rather than a message somebody reads.
///
/// # Errors
///
/// [`DriveError::Store`] if the log will not take the event, [`DriveError::Vcs`]
/// if git will not take the snapshot.
pub fn snapshot(store: &mut Store, repo: &Repo, row: &TaskRow, when: &str) -> Result<Kept> {
    let at = store.head()?;
    let git_ref = checkpoint_ref(&row.mission.to_string(), at.get());
    let sha = repo.checkpoint(&git_ref, &format!("abcc {} {when} {at}", row.id))?;
    let logged = store.append(Event::CheckpointTaken {
        task: row.id,
        sha: sha.to_string(),
        git_ref,
    })?;
    // F844: say what the snapshot left out, so a missing file is not a mystery.
    let skipped = repo.unindexable()?;
    if !skipped.is_empty() {
        store.append(Event::Note {
            text: format!(
                "checkpoint {} left out {} (Windows device names git cannot index)",
                sha.short(),
                skipped.join(", ")
            ),
        })?;
    }
    Ok(Kept {
        id: CheckpointId::at(logged.seq),
        sha,
    })
}

/// A snapshot that was taken and recorded.
///
/// Public because [`snapshot`] is: the operator's take-over is a second caller
/// of the same recipe, in another crate.
#[derive(Debug, Clone)]
pub struct Kept {
    pub id: CheckpointId,
    pub sha: Sha,
}

/// Where the driver takes the task when the attempt is over.
///
/// 🚨 **`Accomplished` is here now, and the Gate milestone is what put it
/// there.** It was absent for the whole of Skeleton because there was nothing
/// entitled to say it; the entitlement is [`Headline::Green`], which requires
/// every declared rung to have produced a measurement and none of them to be
/// red. What still cannot reach it is anything a model said.
enum Landing {
    /// Every declared rung measured, and none of them refused.
    Accomplished,
    /// Nothing measured it, so a human is owed the question.
    HandToOperator { question: String },
    /// The attempt produced no artifact, and no attempt would.
    Failed,
    /// 🚨 **The attempt produced no artifact and another one plausibly
    /// would — so the task goes back on the board rather than into a terminal
    /// state (F548).**
    ///
    /// This is the landing that makes rule 5 true. The driver returns
    /// [`NextAction::Attempt`] here and does not act on it; landing `Failed`
    /// alongside that recommendation *was* acting on it, because `Failed` is
    /// terminal and `TaskState::apply` refuses every command on a terminal state
    /// before it reaches the transition table. The retry budget is the fleet's
    /// (ADR-0010), and a budget that cannot be spent is not a budget.
    Requeue { of: AttemptId },
    /// The operator stopped it and the work is at a checkpoint.
    Hold { checkpoint: CheckpointId },
    /// The operator stopped it and kept nothing.
    Abort,
}

/// The three answers one ending produces: what the attempt was, where the task
/// goes, and what the fleet should do about it. They are computed together
/// because they are one judgement, and splitting them is how two of them start
/// disagreeing.
struct Ending {
    outcome: AttemptOutcome,
    next: Option<NextAction>,
    landing: Landing,
}

/// What to do with the work, given how the phase ended.
fn keep_for(last: &PhaseEnded) -> Keep {
    match last {
        PhaseEnded::Stopped { stop, .. } => stop.keep.clone(),
        // Not the operator's ending, so the work is kept either way. A failed
        // attempt whose tree nobody can look at is a failure report with the
        // evidence deleted.
        PhaseEnded::Answered { .. } | PhaseEnded::Unmeasured { .. } => Keep::AtCheckpoint,
    }
}

/// The one landing a measurement is entitled to produce.
///
/// 🚨 It is a function and not two literals because there are now **two** ways
/// to reach it — the model said it was finished, or it never got to say so and
/// the ladder came back green anyway — and rule 1 is that *only a measurement
/// says `Accomplished`*. Two copies of the landing would be two places for that
/// rule to be edited into disagreement.
fn accomplished() -> Ending {
    Ending {
        outcome: AttemptOutcome::Success,
        next: Some(NextAction::Stop),
        landing: Landing::Accomplished,
    }
}

fn ending(
    last: &PhaseEnded,
    coded: bool,
    attempt: AttemptId,
    kept: Option<&Kept>,
    gate: Option<&Measured>,
    retry_available: bool,
    spent: u32,
) -> Ending {
    match last {
        // The model answered. What the attempt *is* now depends on what the
        // ladder found, and on nothing the model wrote.
        PhaseEnded::Answered { .. } => measured(attempt, kept, gate),
        // 🚨 **The model did not choose this ending, and a green ladder ends
        // it anyway.** David's ruling, 2026-09-10: *the model is allowed to
        // accomplish only if the gate tree is green — and updated.* F655 made the
        // gate get *asked* for an ending the model never chose and deliberately
        // did not make this function read it; the question it left open —
        // whether a gate-green tree the model never declared finished may be
        // called done — is a question about who is allowed to stop, and the
        // operator has answered it. The measurement is.
        //
        // ⚠ **There is nothing here for *and updated*, and writing it would be a
        // defect.** [`abcc_gate::Rung::Structural`] returns `exit: 1` on a tree
        // that changed no tracked file, it runs first, and a refusal breaks the
        // walk — so `Green`, which is every declared rung measured and none of
        // them red, already means the tree carries a change. A driver that
        // re-derived *did anything change* for itself would be a second copy of
        // that rule, and two copies are what drift.
        //
        // ⚠ It reads the headline and not `why`, because `why` says why the
        // *conversation* stopped and the ladder is about the *tree*.
        // [`Why::Denied`] cannot reach here at all — a refused tool call is a
        // `ToolCallEnded` and the loop carries on — and a [`Why::EngineError`]
        // over a tree every declared rung passed is still on the log as itself.
        //
        // ⚠ Only where the coder had its turn. 2027-01-01: a reviewer had found
        // lost cents, the scout of the correction ran out of rounds, and the
        // ladder was green, because it measured the work from before. That was
        // called done with the cents still missing.
        PhaseEnded::Unmeasured { .. }
            if coded && matches!(gate.map(|g| &g.headline), Some(Headline::Green { .. })) =>
        {
            accomplished()
        }
        PhaseEnded::Unmeasured { why, .. } => {
            let next = next_after(why, attempt);
            Ending {
                outcome: classify(why),
                // ⚠ The landing *follows* the next action rather than being
                // asserted beside it. `Landing::Failed` under a
                // `HandToOperator` would be the two disagreeing, which is the
                // thing this struct's doc comment exists to prevent.
                landing: match &next {
                    NextAction::HandToOperator { question } => Landing::HandToOperator {
                        question: question.clone(),
                    },
                    // 🚨 F548. `Attempt` and `Failed` are the pair that used
                    // to disagree, and the disagreement was invisible because
                    // nothing had ever tried to act on the recommendation. The
                    // recommendation still stands either way — what changes is
                    // whether the state it is returned beside can be acted on.
                    NextAction::Attempt { .. } if retry_available => {
                        Landing::Requeue { of: attempt }
                    }
                    // The budget is gone, and ADR-0010's rule is `Attempt`
                    // twice then `HandToOperator`. This is the only place the
                    // hand-off can happen: `RequestOrders` is an edge out of
                    // `Engaged`, and the fleet reads `next` after the attempt.
                    NextAction::Attempt { .. } => Landing::HandToOperator {
                        question: brief::exhausted(spent, why),
                    },
                    NextAction::Stop => Landing::Failed,
                },
                next: Some(next),
            }
        }
        PhaseEnded::Stopped { stop, .. } => stopped(stop, attempt, kept),
    }
}

/// What the ladder found decides where the work goes, and nothing that a model wrote.
fn measured(attempt: AttemptId, kept: Option<&Kept>, gate: Option<&Measured>) -> Ending {
    let artifact = kept.map_or_else(
        || "the attempt's worktree".to_owned(),
        |k| k.sha.as_str().to_owned(),
    );
    let before = gate.is_some_and(|g| g.failed_before.is_some());
    match gate.map(|g| &g.headline) {
        // 🚨 The one path to success in the whole system, and it is a
        // conjunction of measurements: `Green` means every declared rung
        // ran and none of them refused.
        Some(Headline::Green { .. }) => accomplished(),
        // 🚨 A deterministic rung refused. The task goes to the operator
        // rather than to `Failed`, and the recommendation is another
        // attempt — the two do not disagree, because the rule this
        // driver holds is *a task may not go terminal while something is
        // owed to a person*, and a refusal that is one line from landing
        // is exactly what a person should get to look at. F512 is that
        // situation six times over.
        Some(Headline::Red { rung, detail }) => {
            let question = brief::refused(rung, detail, &artifact, before);
            Ending {
                outcome: AttemptOutcome::Refused {
                    rung: rung.clone(),
                    detail: detail.clone(),
                },
                next: Some(NextAction::Attempt {
                    cause: Cause::Retry { of: attempt },
                }),
                landing: Landing::HandToOperator { question },
            }
        }
        // The ladder could not see enough to say either way, and it says
        // exactly what was missing. `Green` is a claim about coverage,
        // so this is neither a pass nor a failure.
        Some(Headline::Unverified { missing }) => {
            let question = brief::unverified(&artifact, missing);
            let why = missing.first().map_or_else(
                || Why::NoCheckerForArtifact {
                    artifact: artifact.clone(),
                },
                |(_, why)| why.clone(),
            );
            Ending {
                outcome: classify(&why),
                next: Some(NextAction::HandToOperator {
                    question: question.clone(),
                }),
                landing: Landing::HandToOperator { question },
            }
        }
        // ⚠ The gate was not asked. Reachable only when the closing
        // snapshot was not taken, which `keep_for` makes impossible for
        // an `Answered` phase — stated rather than asserted, because an
        // unmeasured artifact has an honest sentence and a panic does
        // not.
        None => {
            let question = brief::unverified(&artifact, &[]);
            Ending {
                outcome: AttemptOutcome::Uncertain {
                    why: Why::NoCheckerForArtifact { artifact },
                },
                next: Some(NextAction::HandToOperator {
                    question: question.clone(),
                }),
                landing: Landing::HandToOperator { question },
            }
        }
    }
}

/// The operator stopped it.
fn stopped(stop: &Stop, attempt: AttemptId, kept: Option<&Kept>) -> Ending {
    Ending {
        outcome: AttemptOutcome::Uncertain {
            why: Why::Cancelled {
                by: OPERATOR.to_owned(),
            },
        },
        // ⚠ `Cause::Edit` names no prompt, and the redirect's prompt is not
        // lost by that: it is on the log, in the `ControlApplied` this
        // landing already wrote.
        next: match &stop.keep {
            Keep::AndFork { .. } => Some(NextAction::Attempt {
                cause: Cause::Edit { of: attempt },
            }),
            Keep::AtCheckpoint | Keep::Nothing => None,
        },
        landing: match (&stop.keep, kept) {
            (Keep::Nothing, _) => Landing::Abort,
            (_, Some(k)) => Landing::Hold { checkpoint: k.id },
            // Unreachable through `keep_for`, and stated rather than
            // asserted: a hold whose checkpoint was not taken is not a hold.
            (_, None) => Landing::Failed,
        },
    }
}

/// Which of the four attempt outcomes a phase's `Why` is.
///
/// 🚨 Exhaustive on purpose. `Uncertain` is retryable and `HardFailure` is not,
/// which is the distinction v1's single boolean could not carry — and a
/// thirteenth `Why` should not be able to arrive here and be quietly called a
/// soft failure.
fn classify(why: &Why) -> AttemptOutcome {
    match why {
        // Absences. None of them is a statement about the work.
        Why::NoCheckerForArtifact { .. }
        | Why::CheckerNotOnHost { .. }
        | Why::SpawnFailed { .. }
        | Why::NothingToRun { .. }
        | Why::FailedBeforeRunning { .. }
        | Why::BudgetExhausted { .. }
        | Why::Cancelled { .. }
        | Why::TruncatedAtCap { .. }
        | Why::StaleMeasurement { .. }
        // 🚨 F497 and F496 are absences for the same reason as the nine above:
        // neither says anything about the work. A phase that said nothing was
        // not measured and did not fail, and a conversation that filled the
        // window was cut off rather than judged.
        | Why::SaidNothing { .. }
        | Why::ContextOverflow { .. }
        // 🚨 F829. abcc ended the turn itself, so nothing was measured and
        // nothing failed: the model reasoned past a ceiling and this engine
        // stopped paying for it. An absence, like the eleven above.
        | Why::ReasoningRunaway { .. } => AttemptOutcome::Uncertain { why: why.clone() },
        // The stream went quiet. Another attempt on a less loaded box is a
        // plausible fix, which is what makes it soft.
        Why::Timeout { .. } => AttemptOutcome::SoftFailure { why: why.clone() },
        // A role reaching for a tool its ceiling does not admit, and a fault in
        // this engine, both repeat on the next attempt unchanged.
        Why::Denied { .. } | Why::EngineError { .. } => {
            AttemptOutcome::HardFailure { why: why.clone() }
        }
    }
}

/// What the fleet should do about it, which is a *separate* judgement from what
/// the attempt was: `CheckerNotOnHost` is uncertain and retrying it installs
/// nothing.
fn next_after(why: &Why, attempt: AttemptId) -> NextAction {
    match why {
        Why::BudgetExhausted { .. }
        | Why::TruncatedAtCap { .. }
        | Why::FailedBeforeRunning { .. }
        | Why::StaleMeasurement { .. }
        // The budget went into the reasoning trace and the answer never
        // arrived. The trace's size varies 9,942–16,564 characters on
        // *identical* input (F246), so a second sample is a plausible fix in
        // exactly the way it is for `TruncatedAtCap` above.
        | Why::SaidNothing { .. }
        // The same argument as `SaidNothing` directly above, and it is the
        // same mechanism one step further along: the trace's size varies
        // 9,942-16,564 characters on identical input (F246), so a runaway is
        // a sample rather than a property of the task.
        | Why::ReasoningRunaway { .. }
        | Why::Timeout { .. } => NextAction::Attempt {
            cause: Cause::Retry { of: attempt },
        },
        // 🚨 The one `Why` whose fix is neither another attempt nor giving up:
        // the same body works against a larger window, and loading one is the
        // operator's to do. Retrying against the same server repeats it
        // unchanged; stopping throws away work that is one setting from
        // running.
        Why::ContextOverflow {
            window,
            prompt_tokens,
        } => NextAction::HandToOperator {
            question: brief::overflowed(*window, *prompt_tokens),
        },
        Why::NoCheckerForArtifact { .. }
        | Why::CheckerNotOnHost { .. }
        | Why::SpawnFailed { .. }
        | Why::NothingToRun { .. }
        | Why::Cancelled { .. }
        | Why::Denied { .. }
        | Why::EngineError { .. } => NextAction::Stop,
    }
}
