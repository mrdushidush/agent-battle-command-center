//! An order: what the operator wants done, before anybody knows which tasks it
//! takes.
//!
//! The CTO reads the repository, asks a few things at most, and proposes tasks.
//! Nothing runs before the operator has agreed to them. All of that is on the
//! log under the mission's id, so a plan survives a restart, and a program that
//! ended in the middle of planning simply plans again.

use serde::{Deserialize, Serialize};

use crate::event::{Event, Logged};
use crate::run::MissionPhase;
use crate::seq::MissionId;

/// Something the repository can't answer and the operator can.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Question {
    pub text: String,
    /// Answers to pick from. The operator can always write their own.
    #[serde(default)]
    pub suggestions: Vec<String>,
}

/// A task that does not exist yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Planned {
    pub title: String,
    /// What the coder is told. It sees this, the repository, and
    /// [`Order::words`], but not the other tasks.
    pub prompt: String,
    /// How hard it looks, from 1 to 10. For the map and the statistics.
    pub level: u8,
}

/// One thing that was said about an order, by the CTO or by the operator.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Said {
    Asked(Vec<Question>),
    Replied(String),
    Planned {
        summary: String,
        tasks: Vec<Planned>,
    },
    Failed(String),
}

/// What an order is waiting for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    /// The CTO.
    Plan,
    /// The operator: an answer, a yes, or another try.
    Operator,
    /// Nobody. Its tasks are on the board, or it was dropped.
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Order {
    pub mission: MissionId,
    /// The operator's words.
    pub text: String,
    /// What the CTO saw in the repository when it looked last.
    pub found: String,
    pub said: Vec<Said>,
    pub standing: Standing,
}

impl Order {
    /// The plan that waits for the operator's yes.
    #[must_use]
    pub fn proposed(&self) -> Option<&[Planned]> {
        match self.said.last() {
            Some(Said::Planned { tasks, .. }) if self.standing == Standing::Operator => Some(tasks),
            _ => None,
        }
    }

    /// Whether the plan that the operator agreed to has a task with this text.
    #[must_use]
    pub fn planned(&self, prompt: &str) -> bool {
        let last = self.said.iter().rev().find_map(|said| match said {
            Said::Planned { tasks, .. } => Some(tasks),
            _ => None,
        });
        last.is_some_and(|tasks| tasks.iter().any(|t| t.prompt == prompt))
    }

    /// Everything the operator said about it: the order, and their answers with
    /// what they were asked.
    #[must_use]
    pub fn words(&self) -> String {
        let mut text = self.text.trim().to_owned();
        let mut asked: &[Question] = &[];
        for said in &self.said {
            match said {
                Said::Asked(questions) => asked = questions,
                Said::Replied(words) if !words.trim().is_empty() => {
                    for question in asked {
                        text = text + "\n\nThey were asked: " + question.text.trim();
                    }
                    text = text + "\n\nThey said: " + words.trim();
                    asked = &[];
                }
                _ => {}
            }
        }
        text
    }
}

/// Every order on the log, oldest first.
#[must_use]
pub fn orders<'a>(log: impl IntoIterator<Item = &'a Logged>) -> Vec<Order> {
    let mut all: Vec<Order> = Vec::new();
    // The first thing the CTO says after it began to plan is what it found. The
    // plan itself is recorded as an event of its own.
    let mut looking: Option<MissionId> = None;
    for logged in log {
        let (mission, standing, said) = match &logged.event {
            Event::OrderGiven { mission, text } => {
                all.push(Order {
                    mission: *mission,
                    text: text.clone(),
                    found: String::new(),
                    said: Vec::new(),
                    standing: Standing::Plan,
                });
                continue;
            }
            Event::MissionPhaseEntered {
                mission,
                phase: MissionPhase::Plan,
            } => {
                looking = Some(*mission);
                continue;
            }
            Event::ClaimRecorded { attempt, claim } => {
                if let Some(mission) = looking.take_if(|m| m.born() == attempt.born())
                    && let Some(order) = all.iter_mut().find(|o| o.mission == mission)
                {
                    order.found.clone_from(&claim.text);
                }
                continue;
            }
            Event::PlanAsked { mission, questions } => (
                mission,
                Standing::Operator,
                Some(Said::Asked(questions.clone())),
            ),
            Event::PlanReplied { mission, text } => {
                (mission, Standing::Plan, Some(Said::Replied(text.clone())))
            }
            Event::PlanMade {
                mission,
                summary,
                tasks,
            } => (
                mission,
                Standing::Operator,
                Some(Said::Planned {
                    summary: summary.clone(),
                    tasks: tasks.clone(),
                }),
            ),
            Event::PlanFailed { mission, why } => {
                (mission, Standing::Operator, Some(Said::Failed(why.clone())))
            }
            Event::OrderClosed { mission, .. } => (mission, Standing::Closed, None),
            _ => continue,
        };
        if let Some(order) = all.iter_mut().find(|o| o.mission == *mission) {
            // Closed is the end, also for a plan that was still being written.
            if order.standing != Standing::Closed {
                order.standing = standing;
                order.said.extend(said);
            }
        }
    }
    all
}
