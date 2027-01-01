//! The CTO: from an order to tasks.
//!
//! Two calls. In the first the model looks around in the repository with
//! read-only tools and says what it found. In the second it has no tools and has
//! to answer in a fixed shape: tasks, or, once per order, questions. Asking for
//! tools and for a shape in one call makes a local server give up one of them.
//!
//! It only proposes. The tasks come onto the board when the operator agrees.

use std::fmt::Write as _;
use std::fs;
use std::path::Path;

use serde::Deserialize;

use abcc_core::event::Event;
use abcc_core::order::{Order, Planned, Question, Said};
use abcc_core::redact::Secrets;
use abcc_core::run::MissionPhase;
use abcc_core::seq::AttemptId;
use abcc_engine::control::ControlPoint;
use abcc_engine::head::Head;
use abcc_engine::provider::{Body, Provider, Schema, Thinking};
use abcc_engine::tools::Tier;
use abcc_engine::turn::{Limits, NoTools, PhaseEnded, Tools, TurnLoop};
use abcc_engine::workspace::Workspace;
use abcc_store::Store;
use abcc_vcs::{Repo, checkpoint_ref};

use crate::{DriveError, Result, StoreJournal};

/// A plan with more tasks than this is no plan that anybody reads.
pub const MOST_TASKS: usize = 8;
const MOST_QUESTIONS: usize = 3;
/// Looking around is not the work. A model that is not done by then plans with
/// what it has.
const ROUNDS: u32 = 16;

/// With questions, which come first: a model that has to write its tasks before it
/// can ask has nothing left to ask.
///
/// `notes` is first in both, as in QA's form: the CTO answers without thinking
/// before it, so it thinks in the first field there is. Without this one, that
/// was the middle of the coder's task.
const FIRST: Schema = Schema {
    name: "plan_or_questions",
    json: r#"{
  "type": "object",
  "additionalProperties": false,
  "required": ["notes", "questions", "summary", "tasks"],
  "properties": {
    "notes": { "type": "string" },
    "questions": {
      "type": "array",
      "maxItems": 3,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["question", "suggestions"],
        "properties": {
          "question": { "type": "string" },
          "suggestions": { "type": "array", "maxItems": 4, "items": { "type": "string" } }
        }
      }
    },
    "summary": { "type": "string" },
    "tasks": {
      "type": "array",
      "maxItems": 8,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["title", "what", "level"],
        "properties": {
          "title": { "type": "string" },
          "what": { "type": "string" },
          "level": { "type": "integer" }
        }
      }
    }
  }
}"#,
};

const SECOND: Schema = Schema {
    name: "plan",
    json: r#"{
  "type": "object",
  "additionalProperties": false,
  "required": ["notes", "summary", "tasks"],
  "properties": {
    "notes": { "type": "string" },
    "summary": { "type": "string" },
    "tasks": {
      "type": "array",
      "maxItems": 8,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["title", "what", "level"],
        "properties": {
          "title": { "type": "string" },
          "what": { "type": "string" },
          "level": { "type": "integer" }
        }
      }
    }
  }
}"#,
};

/// Everything the CTO works with.
pub struct Planner<'a> {
    pub store: &'a mut Store,
    pub repo: &'a Repo,
    pub provider: &'a dyn Provider,
    pub model: String,
    pub worktrees: &'a Path,
    pub limits: Limits,
    pub secrets: Secrets,
}

#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    summary: String,
    #[serde(default)]
    questions: Vec<Asked>,
    #[serde(default)]
    tasks: Vec<Task>,
}

#[derive(Deserialize)]
struct Asked {
    question: String,
    #[serde(default)]
    suggestions: Vec<String>,
}

#[derive(Deserialize)]
struct Task {
    title: String,
    what: String,
    #[serde(default)]
    level: i64,
}

impl Planner<'_> {
    /// Plan this order, and put on the log what came of it: questions, tasks, or
    /// why there is no plan. When the operator stops it, nothing is added.
    ///
    /// # Errors
    ///
    /// [`DriveError`] if the log or git fails. A model that fails is no error
    /// here: the order then says so, and the operator can have it try again.
    pub fn plan(&mut self, order: &Order, control: &mut ControlPoint) -> Result<()> {
        let mission = order.mission;
        self.store.append(Event::MissionPhaseEntered {
            mission,
            phase: MissionPhase::Plan,
        })?;
        let Some(found) = self.look(order, control)? else {
            return Ok(());
        };
        // Thinking before it writes the plan down took the champion more than a
        // minute for an order of three small functions, so that is the second try
        // and not the first.
        let usual = self.limits.sampling.thinking;
        let mut event = None;
        for thinking in [Some(Thinking::Off), usual] {
            let next = match self.ask(order, &found, thinking, control)? {
                PhaseEnded::Stopped { .. } => return Ok(()),
                PhaseEnded::Unmeasured { why, .. } => Err(why.to_string()),
                PhaseEnded::Answered { text, .. } => read(&text, may_ask(order)),
            };
            let failed = next.is_err();
            event = Some(match next {
                Ok(Read::Questions(questions)) => Event::PlanAsked { mission, questions },
                Ok(Read::Tasks(summary, tasks)) => Event::PlanMade {
                    mission,
                    summary,
                    tasks,
                },
                Err(why) => Event::PlanFailed { mission, why },
            });
            if !failed {
                break;
            }
        }
        if let Some(event) = event {
            self.store.append(event)?;
        }
        Ok(())
    }

    /// What is in the repository, as far as the order is about it. `None` when
    /// the operator stopped it.
    fn look(&mut self, order: &Order, control: &mut ControlPoint) -> Result<Option<String>> {
        // A snapshot and not the checkout: ignored files stay out of it, and with
        // them whatever passwords lie around there.
        let at = self.store.head()?.get();
        let name = order.mission.to_string();
        let sha = self.repo.checkpoint(
            &checkpoint_ref(&name, at),
            &format!("abcc plan {name} {at}"),
        )?;
        fs::create_dir_all(self.worktrees).map_err(|source| DriveError::Io {
            what: "creating the worktree directory",
            source,
        })?;
        let path = self.worktrees.join(format!("plan-{name}-{at}"));
        let worktree = self.repo.open_worktree(&path, &sha)?;
        let ended = Workspace::open(worktree.path())
            .map_err(|source| DriveError::Io {
                what: "opening the planner's workspace",
                source,
            })
            .and_then(|workspace| {
                let workspace = workspace.watching(control.watch());
                let limits = Limits {
                    rounds: self.limits.rounds.min(ROUNDS),
                    ..crate::reads(self.limits)
                };
                let text = looking(order);
                self.call(order, text, &workspace, Tier::Read, None, limits, control)
            });
        worktree.close()?;
        Ok(match ended? {
            PhaseEnded::Answered { text, .. } => Some(text),
            PhaseEnded::Stopped { .. } => None,
            // It was still reading, or said nothing. It can plan all the same.
            PhaseEnded::Unmeasured { .. } => Some(order.found.clone()),
        })
    }

    fn ask(
        &mut self,
        order: &Order,
        found: &str,
        thinking: Option<Thinking>,
        control: &mut ControlPoint,
    ) -> Result<PhaseEnded> {
        let schema = if may_ask(order) { FIRST } else { SECOND };
        let text = planning(order, found);
        let mut limits = self.limits;
        limits.sampling.thinking = thinking;
        self.call(
            order,
            text,
            &NoTools::for_head(Head::Engineering),
            Tier::NoTools,
            Some(schema),
            limits,
            control,
        )
    }

    #[expect(clippy::too_many_arguments, reason = "two callers, a few lines away")]
    fn call(
        &mut self,
        order: &Order,
        text: String,
        tools: &dyn Tools,
        ceiling: Tier,
        schema: Option<Schema>,
        limits: Limits,
        control: &mut ControlPoint,
    ) -> Result<PhaseEnded> {
        let attempt = AttemptId::at(order.mission.born());
        let said = self.secrets.scrub(text);
        let mut body = Body::opening(said.text.as_str());
        self.store.append(Event::BriefRecorded {
            attempt,
            text: said.text,
        })?;
        let mut journal = StoreJournal::new(self.store);
        let ended = TurnLoop::new(self.provider, tools, self.model.clone())
            .limits(limits)
            .ceiling(ceiling)
            .secrets(self.secrets.clone())
            .run(
                Head::Engineering,
                attempt,
                schema,
                &mut body,
                control,
                &mut journal,
            );
        journal.into_result()?;
        Ok(ended)
    }
}

/// Once per order, and not about a plan the operator has seen already.
fn may_ask(order: &Order) -> bool {
    !order
        .said
        .iter()
        .any(|s| matches!(s, Said::Asked(_) | Said::Planned { .. }))
}

enum Read {
    Questions(Vec<Question>),
    Tasks(String, Vec<Planned>),
}

/// The model's answer, or why it is no plan, as a sentence for the operator.
fn read(text: &str, may_ask: bool) -> std::result::Result<Read, String> {
    let answer: Answer = serde_json::from_str(text.trim())
        .map_err(|e| format!("The plan came in a form that can't be read: {e}."))?;
    let line = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let questions: Vec<Question> = answer
        .questions
        .into_iter()
        .filter(|q| !q.question.trim().is_empty())
        .take(MOST_QUESTIONS)
        .map(|q| Question {
            text: line(&q.question),
            suggestions: q.suggestions.iter().map(|s| line(s)).collect(),
        })
        .collect();
    if may_ask && !questions.is_empty() {
        return Ok(Read::Questions(questions));
    }
    let tasks: Vec<Planned> = answer
        .tasks
        .into_iter()
        .filter(|t| !t.title.trim().is_empty())
        .take(MOST_TASKS)
        .map(|t| Planned {
            title: line(&t.title),
            prompt: t.what.trim().to_owned(),
            level: u8::try_from(t.level.clamp(1, 10)).unwrap_or(1),
        })
        .collect();
    if tasks.is_empty() {
        return Err("It came back without a single task.".to_owned());
    }
    Ok(Read::Tasks(line(&answer.summary), tasks))
}

/// The order, and everything that was said about it since.
fn so_far(order: &Order) -> String {
    let mut text = format!("## The order\n\n{}\n", order.text.trim());
    for said in &order.said {
        match said {
            Said::Asked(questions) => {
                text.push_str("\n## You asked the operator\n\n");
                for q in questions {
                    let _ = writeln!(text, "- {}", q.text);
                }
            }
            Said::Replied(words) if words.trim().is_empty() => {}
            Said::Replied(words) => {
                let _ = write!(text, "\n## The operator said\n\n{}\n", words.trim());
            }
            Said::Planned { tasks, .. } => {
                text.push_str("\n## You proposed\n\n");
                for (n, task) in tasks.iter().enumerate() {
                    let _ = writeln!(text, "{}. {}: {}", n + 1, task.title, task.prompt);
                }
            }
            Said::Failed(why) => {
                let _ = write!(text, "\n## Your last try gave no plan\n\n{why}\n");
            }
        }
    }
    text
}

fn looking(order: &Order) -> String {
    let mut text = so_far(order);
    if !order.found.trim().is_empty() {
        let _ = write!(
            text,
            "\n## What you found when you looked before\n\n{}\n\nLook again only where this \
             does not tell you enough.\n",
            order.found.trim()
        );
    }
    text.push_str(
        "\n## What is wanted from you now\n\n\
         Look around in the repository: how it is laid out, where this order belongs, what is \
         there already that it touches, and where and how its tests are written. Read no more \
         than you need for that. Then stop asking for tools and write two things down.\n\n\
         First what you found, in 20 lines at most: the files and the functions with their \
         names as they are.\n\n\
         Then what you decide. Go through the order word by word. Say what each thing in it \
         means, what goes in and what comes out, and what happens in the odd cases. Where the \
         order leaves something open, decide it the way the operator would most likely want it. \
         Work out one small example by hand for everything that calculates or changes something, \
         with real values, and check it against the words of the order. This is the place to \
         think and to change your mind: afterwards you only write down what is decided here. \
         What only the operator can know, keep as a question. Write no code, and do not plan how \
         it is calculated: you can't try it out here, and a recipe that nobody tried is often \
         wrong. Say what has to be true of the result instead.\n",
    );
    text
}

fn planning(order: &Order, found: &str) -> String {
    let mut text = so_far(order);
    let found = match found.trim() {
        "" => "(You did not get to the end of looking around.)",
        found => found,
    };
    let _ = write!(
        text,
        "\n## What you found in the repository, and what you decided\n\n{found}\n"
    );
    text.push_str(
        "\n## What is wanted from you now\n\n\
         `notes` is yours, and nobody reads it. If something is still open, settle it there, in \
         a few lines.\n\n\
         Then split the order into tasks, in the order in which they are done. Use as few as it \
         takes, and one is fine. Each task:\n\n\
         - `title`: one short line that says what will be there afterwards.\n\
         - `what`: everything the coder has to know. It sees this text, the order and the \
           repository, but not the other tasks. Name the files, the functions, how they \
           behave, also in the odd cases, and the tests to write. Say what goes in and what has \
           to come out, with examples. Do not say how to calculate it, and give no steps: the \
           coder has more time to think than you, and finds the way. By now you have made up \
           your mind: no other way that you thought of, and no \"maybe\", \"actually\" or \"I \
           will assume\".\n\
         - `level`: how hard it is, from 1 (a line or two) to 10 (few people could do it).\n\n\
         `summary` is for the operator, who reads it before anybody starts and then says yes or \
         no. Nothing of it exists yet, so write what they will get, not what was done: one or two \
         plain sentences, and whatever you decided that the order left open. They may not be a \
         programmer.\n",
    );
    text.push_str(if may_ask(order) {
        "\n`questions` is empty almost always. Ask only if the answer changes what gets built and \
         neither the order nor the repository gives it: 3 questions at most, each in words that \
         somebody who does not program understands, with an example where that helps, and \
         with two to four short answers to pick from in `suggestions`. If you ask, leave `tasks` \
         empty: you plan when you have the answers. What you can decide sensibly yourself, decide.\n"
    } else {
        "\nYou can't ask anything any more. Decide what is still open yourself.\n"
    });
    text
}
