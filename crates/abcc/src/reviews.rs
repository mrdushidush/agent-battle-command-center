//! Reviews of finished work, beside the crew.
//!
//! A review needs no model of this computer, so the crew goes on with the next
//! order in the meantime. It starts by itself when the last task of an order is
//! won, once for every order. What it finds goes on the log and to the operator.
//! If something serious is among it, the work goes back to the crew with those
//! words, also once: whatever the crew makes of them, the operator decides next.

use std::sync::{Arc, Mutex};
use std::thread;

use abcc_core::event::{Control, Event, Logged};
use abcc_core::review::Finding;
use abcc_core::seq::{MissionId, TaskId};
use abcc_core::task::{Command, TaskState};
use abcc_engine::control::{ControlHandle, ControlPoint, Watch};
use abcc_store::{Applied, Store};
use abcc_web::{Live, Reading};

use crate::fun::read_all;
use crate::land::{self, ForReview};
use crate::reviewer::{Pages, Review, Setting, points};
use crate::runner::{Inner, Runner, in_words, left, locked, not_on_the_branch, nothing_on_top};
use crate::{AppError, ops};

/// The reviews that are going on, the one at work first.
#[derive(Default)]
pub(crate) struct Reviews {
    open: Mutex<Vec<(Reading, ControlHandle)>>,
    /// One at a time: a subscription does not like two at once.
    turn: Mutex<()>,
}

impl Reviews {
    /// Why the page can't turn away now.
    pub(crate) fn busy(&self) -> Option<String> {
        let open = locked(&self.open);
        let by = &open.first()?.0.by;
        Some(format!(
            "{by} still reads the work here. Wait for it, or skip the review."
        ))
    }

    /// Takes a review up, unless there is one of this mission already. Skipping
    /// it works for as long as somebody holds on to the answer.
    fn open(&self, reading: Reading, live: &Live) -> Option<ControlPoint> {
        let mut open = locked(&self.open);
        if open.iter().any(|(r, _)| r.mission == reading.mission) {
            return None;
        }
        let (control, handle) = ControlPoint::new();
        open.push((reading, handle));
        Self::tell(&open, live);
        Some(control)
    }

    fn close(&self, mission: i64, live: &Live) {
        let mut open = locked(&self.open);
        open.retain(|(r, _)| r.mission != mission);
        Self::tell(&open, live);
    }

    fn tell(open: &[(Reading, ControlHandle)], live: &Live) {
        live.reviewing(open.iter().map(|(reading, _)| reading.clone()).collect());
    }

    pub(crate) fn skip(&self, mission: i64) -> Result<(), AppError> {
        let open = locked(&self.open);
        let found = open.iter().find(|(r, _)| r.mission == mission);
        let (_, handle) = found
            .ok_or_else(|| AppError::Refused("Nobody reads that work any more.".to_owned()))?;
        // It may end in this very moment. Then there is nothing to skip.
        let _ = handle.request(Control::Kill);
        Ok(())
    }
}

/// Takes a review off the list, also one that ended in a panic.
struct Open {
    inner: Arc<Inner>,
    mission: i64,
}

impl Drop for Open {
    fn drop(&mut self) {
        self.inner.reviews.close(self.mission, &self.inner.live);
    }
}

impl Inner {
    /// The crew is through with this task. Whatever goes wrong here costs a
    /// review and nothing else, and the run goes on.
    pub(crate) fn has_landed(self: &Arc<Self>, task: TaskId) {
        if let Err(e) = self.review(task, false) {
            eprintln!("no review of {task}: {e}");
        }
    }

    /// Have the work of an order read, from its last task on.
    pub(crate) fn review(self: &Arc<Self>, task: TaskId, by_hand: bool) -> Result<(), AppError> {
        let setting = Setting::read();
        let Some(by) = setting.name() else {
            if by_hand {
                return Err(AppError::Refused(
                    "Nobody is set to review. Pick a reviewer first.".to_owned(),
                ));
            }
            return Ok(());
        };
        let store = ops::open_log(&ops::ground(&self.at)?.home)?;
        let mission = ops::row(&store, task)?.mission;
        if by_hand {
            good(&store, task)?;
            // Read now, the whole of it would never be read by itself.
            if is_more_to_come(&store, task)? {
                return Err(AppError::Refused(
                    "More tasks of this order are still to come. They are read together."
                        .to_owned(),
                ));
            }
        } else if good(&store, task).is_err()
            || is_more_to_come(&store, task)?
            || was_read(&read_all(&store)?, mission)
        {
            return Ok(());
        }
        let reading = Reading {
            mission: mission.born().get(),
            task: task.born().get(),
            by: by.to_owned(),
        };
        let Some(control) = self.reviews.open(reading, &self.live) else {
            return Ok(());
        };
        let open = Open {
            inner: Arc::clone(self),
            mission: mission.born().get(),
        };
        thread::spawn(move || {
            let inner = Arc::clone(&open.inner);
            let _one = locked(&inner.reviews.turn);
            if let Err(e) = inner.read_work(&setting, by, mission, task, &control.watch()) {
                eprintln!("the review of {task} broke off: {}", in_words(&e));
            }
        });
        Ok(())
    }

    fn read_work(
        self: &Arc<Self>,
        setting: &Setting,
        by: &str,
        mission: MissionId,
        task: TaskId,
        watch: &Watch,
    ) -> Result<(), AppError> {
        let ground = ops::ground(&self.at)?;
        let mut store = ops::open_log(&ground.home)?;
        let by = by.to_owned();
        let ForReview { attempt, pages } = land::for_review(&ground, &store, task)?;
        let Pages {
            text,
            files,
            left_out,
        } = pages;
        let scrub = ops::secrets().scrub(text);
        let mut text = scrub.text.into_string();
        if !scrub.removed.is_empty() {
            text.push_str(
                "\n[redacted] stands for something that looked like a password. It was taken \
                 out before this was sent, so it is nothing that is wrong with the work.\n",
            );
        }
        let skipped = || Err("You skipped it.".to_owned());
        let said = if watch.interrupted() {
            skipped()
        } else {
            store.append(Event::ReviewAsked {
                mission,
                task,
                attempt,
                by: by.clone(),
                files,
                left_out,
                bytes: text.len() as u64,
            })?;
            setting.ask(&text, &ground.home.root().join("review"), watch)
        };
        let Review {
            verdict,
            mut findings,
            spent,
        } = match said {
            Ok(review) => review,
            Err(why) => {
                store.append(Event::ReviewFailed {
                    mission,
                    task,
                    attempt,
                    by,
                    // its first line can be anything that its program printed
                    why: ops::said(&why),
                })?;
                return Ok(());
            }
        };
        for Finding {
            place,
            problem,
            shows,
            ..
        } in &mut findings
        {
            for text in [place, problem, shows] {
                *text = ops::said(text);
            }
        }
        let points = points(&findings);
        // Asked before the new review is on the log, and while no button works.
        let _one = locked(&self.orders);
        let first = !was_sent_back(&read_all(&store)?, mission);
        store.append(Event::ReviewMade {
            mission,
            task,
            attempt,
            by: by.clone(),
            verdict: ops::said(&verdict),
            findings,
            spent,
        })?;
        if points.is_empty() || !first || !is_untouched(&store, task, attempt)? {
            return Ok(());
        }
        self.send_back(&mut store, task, by, points)
    }

    /// The crew goes on from the work, with the reviewer's words. Like the
    /// operator's: the words first, because the crew may be at work on another
    /// task and takes this one up the moment it is on hold.
    fn send_back(
        self: &Arc<Self>,
        store: &mut Store,
        task: TaskId,
        by: String,
        points: String,
    ) -> Result<(), AppError> {
        let checkpoint = left(store, task)?;
        store.together(|log| {
            log.append(Event::SentBack { task, by, points })?;
            match log.apply(task, Command::SendBack { checkpoint })? {
                Applied::Moved(_) => Ok(()),
                Applied::Refused { refusal, .. } => Err(AppError::Refused(refusal.to_string())),
            }
        })?;
        Runner::of(self).start_unless_it_rests();
        Ok(())
    }
}

/// Work that could be accepted as it is.
fn good(store: &Store, task: TaskId) -> Result<(), AppError> {
    if !matches!(ops::row(store, task)?.state, TaskState::Accomplished { .. }) {
        return Err(AppError::Refused(
            "Only finished work that passed its checks is reviewed.".to_owned(),
        ));
    }
    not_on_the_branch(store, task)?;
    nothing_on_top(store, task)
}

/// Whether a task of the same order still waits for this one.
fn is_more_to_come(store: &Store, task: TaskId) -> Result<bool, AppError> {
    for row in store.tasks()? {
        if row.state == TaskState::Queued && store.follows(row.id)?.contains(&task) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether the work of this mission went out for a review before.
fn was_read(log: &[Logged], of: MissionId) -> bool {
    log.iter().any(|l| match &l.event {
        Event::ReviewAsked { mission, .. } | Event::ReviewFailed { mission, .. } => *mission == of,
        _ => false,
    })
}

fn was_sent_back(log: &[Logged], of: MissionId) -> bool {
    let reviewed = |task: TaskId| {
        log.iter().any(|l| {
            matches!(&l.event, Event::ReviewMade { mission, task: t, .. } if *mission == of && *t == task)
        })
    };
    log.iter()
        .any(|l| matches!(&l.event, Event::SentBack { task, .. } if reviewed(*task)))
}

/// Whether the work is still the one that was read, and nobody has decided on it.
fn is_untouched(
    store: &Store,
    task: TaskId,
    read: abcc_core::seq::AttemptId,
) -> Result<bool, AppError> {
    let last = store.task_history(task)?.into_iter().rev().find_map(|l| {
        matches!(l.event, Event::AttemptStarted { .. })
            .then(|| abcc_core::seq::AttemptId::at(l.seq))
    });
    Ok(last == Some(read) && good(store, task).is_ok())
}
