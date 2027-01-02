//! A talk between the operator and the CTO about a task that is stuck.
//!
//! The crew gave up and the task waits. Instead of sending it off once more with
//! the same words, the operator asks the CTO what went wrong. The CTO reads the
//! work as it was left and answers, and when it is clear what should be different
//! it writes down what the crew is to be told. That is a proposal: the crew goes
//! on when the operator says so, and not because a model said anything.
//!
//! All of it is on the log under the task. Each thing the operator says has the
//! number of its own event, and what the CTO's model calls write is filed under
//! an attempt with that number. Both are numbers of events, so there is no
//! attempt that it could be taken for.

use crate::event::{Event, Logged};
use crate::seq::{Seq, TaskId};

/// One thing that was said.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Line {
    /// Empty: they only want to know what went wrong.
    Operator(String),
    Cto {
        text: String,
        /// What the crew would be told. Empty as long as that is not clear.
        proposal: String,
    },
    /// The CTO gave no answer, and why.
    Failed(String),
}

/// Who has to say something now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    Cto,
    Operator,
    /// Nobody. The operator left it, or the task is not stuck any more.
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Talk {
    pub task: TaskId,
    /// What the operator said last, by the number of its event.
    pub turn: Seq,
    /// What the CTO saw when it looked at the work last.
    pub found: String,
    pub said: Vec<Line>,
    pub standing: Standing,
}

impl Talk {
    /// What the crew would be told, if the CTO's last answer has that in it.
    #[must_use]
    pub fn proposed(&self) -> Option<&str> {
        match self.said.last() {
            Some(Line::Cto { proposal, .. })
                if self.standing == Standing::Operator && !proposal.trim().is_empty() =>
            {
                Some(proposal)
            }
            _ => None,
        }
    }
}

/// Every talk on the log, oldest first.
#[must_use]
pub fn talks<'a>(log: impl IntoIterator<Item = &'a Logged>) -> Vec<Talk> {
    let mut all: Vec<Talk> = Vec::new();
    for logged in log {
        let open = |task: TaskId| {
            move |talk: &&mut Talk| talk.task == task && talk.standing != Standing::Closed
        };
        match &logged.event {
            Event::TalkSaid { task, text } => {
                let said = Line::Operator(text.clone());
                if let Some(talk) = all.iter_mut().find(open(*task)) {
                    talk.said.push(said);
                    talk.turn = logged.seq;
                    talk.standing = Standing::Cto;
                } else {
                    all.push(Talk {
                        task: *task,
                        turn: logged.seq,
                        found: String::new(),
                        said: vec![said],
                        standing: Standing::Cto,
                    });
                }
            }
            // What it found comes first, in words. The answer is in a fixed shape,
            // and an event of its own.
            Event::ClaimRecorded { attempt, claim } => {
                if let Some(talk) = all.iter_mut().find(|t| t.turn == attempt.born())
                    && !claim.text.trim_start().starts_with('{')
                {
                    talk.found.clone_from(&claim.text);
                }
            }
            // An answer that comes after the operator left, or said something
            // else, is an answer to nothing.
            Event::TalkAnswered {
                task,
                turn,
                text,
                proposal,
                done: _,
            } => {
                if let Some(talk) = all.iter_mut().find(open(*task)).filter(|t| t.waits(*turn)) {
                    talk.said.push(Line::Cto {
                        text: text.clone(),
                        proposal: proposal.clone(),
                    });
                    talk.standing = Standing::Operator;
                }
            }
            Event::TalkFailed { task, turn, why } => {
                if let Some(talk) = all.iter_mut().find(open(*task)).filter(|t| t.waits(*turn)) {
                    talk.said.push(Line::Failed(why.clone()));
                    talk.standing = Standing::Operator;
                }
            }
            // It is a talk about a task that stands still. Whatever moves the task
            // ends it: the crew goes on, or the operator took it off the board.
            Event::TalkClosed { task } | Event::TaskTransitioned { task, .. } => {
                if let Some(talk) = all.iter_mut().find(open(*task)) {
                    talk.standing = Standing::Closed;
                }
            }
            _ => {}
        }
    }
    all
}

impl Talk {
    fn waits(&self, turn: Seq) -> bool {
        self.standing == Standing::Cto && self.turn == turn
    }
}
