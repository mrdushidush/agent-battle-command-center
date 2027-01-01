//! Commands that wait for the operator, and their answers.

use std::collections::HashSet;
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use abcc_core::event::{Event, Logged};
use abcc_core::redact::Secrets;
use abcc_core::seq::{Seq, TaskId};
use abcc_engine::control::{InFlight, Watch};
use abcc_engine::permit::{self, Answer, Permit};
use abcc_store::{Store, StoreError};

/// How often a waiting command looks whether the attempt was stopped.
const LOOK: Duration = Duration::from_millis(50);

pub(crate) struct Questions {
    in_flight: InFlight,
    secrets: Secrets,
    desk: Mutex<Desk>,
    answered: Condvar,
}

struct Desk {
    log: Store,
    open: Option<Open>,
    /// Said yes to once is yes for that task: a second try starts in a clean
    /// folder and needs the same command again.
    allowed: HashSet<(TaskId, String)>,
    /// And no is no: a model that was refused a command often asks for a part of
    /// it a few seconds later.
    refused: Vec<(TaskId, String)>,
}

struct Open {
    asked: Seq,
    task: TaskId,
    answer: Option<bool>,
}

impl Questions {
    pub(crate) fn new(log: Store, in_flight: InFlight, secrets: Secrets) -> Questions {
        Questions {
            in_flight,
            secrets,
            desk: Mutex::new(Desk {
                log,
                open: None,
                allowed: HashSet::new(),
                refused: Vec::new(),
            }),
            answered: Condvar::new(),
        }
    }

    /// The operator's answer to the question with this number. `false` if that
    /// question is not open any more.
    pub(crate) fn answer(&self, asked: Seq, allowed: bool) -> Result<bool, StoreError> {
        let mut desk = self.locked();
        let task = match &desk.open {
            Some(open) if open.asked == asked && open.answer.is_none() => open.task,
            _ => return Ok(false),
        };
        // The log first: an answer that is not on it did not happen.
        desk.log.append(Event::PermissionAnswered {
            task,
            asked,
            allowed,
        })?;
        if let Some(open) = &mut desk.open {
            open.answer = Some(allowed);
        }
        self.answered.notify_all();
        Ok(true)
    }

    /// The operator said something new about this task, so what they refused may
    /// be asked again.
    pub(crate) fn forget_refusals(&self, task: TaskId) {
        self.locked().refused.retain(|(of, _)| *of != task);
    }

    fn locked(&self) -> MutexGuard<'_, Desk> {
        self.desk.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Permit for Questions {
    fn ask(&self, command: &str, watch: &Watch) -> Answer {
        let Some(task) = self.in_flight.flying() else {
            return Answer::Stopped;
        };
        let mut desk = self.locked();
        let said = (task, command.to_owned());
        if desk.allowed.contains(&said) {
            return Answer::Allowed;
        }
        let mut refused = desk.refused.iter();
        if refused.any(|(of, before)| *of == task && permit::is_again(command, before)) {
            return Answer::Refused;
        }
        let question = Event::PermissionAsked {
            task,
            command: self.secrets.scrub(command).text,
        };
        // A question that could not be written down is one nobody can answer.
        let Ok(Logged { seq: asked, .. }) = desk.log.append(question) else {
            return Answer::Refused;
        };
        desk.open = Some(Open {
            asked,
            task,
            answer: None,
        });
        let answer = loop {
            if let Some(allowed) = desk.open.as_ref().and_then(|open| open.answer) {
                break if allowed {
                    Answer::Allowed
                } else {
                    Answer::Refused
                };
            }
            if watch.interrupted() {
                break Answer::Stopped;
            }
            desk = self
                .answered
                .wait_timeout(desk, LOOK)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        };
        desk.open = None;
        match answer {
            Answer::Allowed => drop(desk.allowed.insert(said)),
            Answer::Refused => desk.refused.push(said),
            Answer::Stopped => {}
        }
        answer
    }
}
