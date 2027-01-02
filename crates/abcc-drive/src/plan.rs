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
use abcc_core::seq::{AttemptId, MissionId};
use abcc_engine::control::ControlPoint;
use abcc_engine::head::Head;
use abcc_engine::provider::{Body, Provider, Schema, Thinking};
use abcc_engine::tools::Tier;
use abcc_engine::turn::{Limits, NoTools, PhaseEnded, Tools, TurnLoop};
use abcc_engine::workspace::Workspace;
use abcc_store::Store;
use abcc_vcs::{Repo, Sha, checkpoint_ref};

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
///
/// A task is lists and not a text, because a text invites a recipe, and told not to
/// write one the champion still did: two of three plans for dividing money had
/// steps that lose cents. These lists have no place for steps.
///
/// Each part says of what kind it is, for [`joined`].
const FIRST: Schema = Schema {
    name: "plan_or_questions",
    json: r#"{
  "type": "object",
  "additionalProperties": false,
  "required": ["notes", "questions", "tasks_asked_for", "they_will_get", "tasks", "why_another_number"],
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
    "tasks_asked_for": { "type": "integer" },
    "they_will_get": { "type": "string" },
    "tasks": {
      "type": "array",
      "maxItems": 8,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["title", "parts", "must_hold", "examples", "level"],
        "properties": {
          "title": { "type": "string" },
          "parts": {
            "type": "array",
            "maxItems": 12,
            "items": {
              "type": "object",
              "additionalProperties": false,
              "required": ["file", "kind", "name", "gives"],
              "properties": {
                "file": { "type": "string" },
                "kind": { "type": "string", "enum": ["code", "tests", "declaration", "other"] },
                "name": { "type": "string" },
                "gives": { "type": "string" }
              }
            }
          },
          "must_hold": { "type": "array", "maxItems": 12, "items": { "type": "string" } },
          "examples": { "type": "array", "maxItems": 12, "items": { "type": "string" } },
          "level": { "type": "integer" }
        }
      }
    },
    "why_another_number": { "type": "string" }
  }
}"#,
};

const SECOND: Schema = Schema {
    name: "plan",
    json: r#"{
  "type": "object",
  "additionalProperties": false,
  "required": ["notes", "tasks_asked_for", "they_will_get", "tasks", "why_another_number"],
  "properties": {
    "notes": { "type": "string" },
    "tasks_asked_for": { "type": "integer" },
    "they_will_get": { "type": "string" },
    "tasks": {
      "type": "array",
      "maxItems": 8,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["title", "parts", "must_hold", "examples", "level"],
        "properties": {
          "title": { "type": "string" },
          "parts": {
            "type": "array",
            "maxItems": 12,
            "items": {
              "type": "object",
              "additionalProperties": false,
              "required": ["file", "kind", "name", "gives"],
              "properties": {
                "file": { "type": "string" },
                "kind": { "type": "string", "enum": ["code", "tests", "declaration", "other"] },
                "name": { "type": "string" },
                "gives": { "type": "string" }
              }
            }
          },
          "must_hold": { "type": "array", "maxItems": 12, "items": { "type": "string" } },
          "examples": { "type": "array", "maxItems": 12, "items": { "type": "string" } },
          "level": { "type": "integer" }
        }
      }
    },
    "why_another_number": { "type": "string" }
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
    #[serde(default, alias = "they_will_get")]
    summary: String,
    #[serde(default)]
    questions: Vec<Asked>,
    /// How many tasks the operator asked for. 0 when they left that to the CTO.
    #[serde(default)]
    tasks_asked_for: i64,
    #[serde(default)]
    tasks: Vec<Task>,
    #[serde(default)]
    why_another_number: String,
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
    #[serde(default)]
    parts: Vec<Part>,
    #[serde(default)]
    must_hold: Vec<String>,
    #[serde(default)]
    examples: Vec<String>,
    #[serde(default)]
    level: i64,
}

#[derive(Deserialize)]
struct Part {
    #[serde(default)]
    file: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    gives: String,
}

impl Task {
    fn belongs_to_another(&self) -> bool {
        let small = |part: &Part| matches!(part.kind.as_str(), "tests" | "declaration");
        !self.parts.is_empty() && self.parts.iter().all(small)
    }

    fn take_in(&mut self, other: Task) {
        self.parts.extend(other.parts);
        self.must_hold.extend(other.must_hold);
        self.examples.extend(other.examples);
        self.level = self.level.max(other.level);
    }

    /// What the coder reads.
    fn prompt(&self) -> String {
        let parts = self.parts.iter().map(|part| {
            let fields = [&part.file, &part.name, &part.gives].map(|s| line(s));
            let fields = fields.into_iter().filter(|s| !s.is_empty());
            fields.collect::<Vec<_>>().join(": ")
        });
        let all = |lines: &[String]| lines.iter().map(|s| line(s)).collect::<Vec<_>>();
        let mut text = String::new();
        for (head, lines) in [
            ("What will be there:", parts.collect()),
            ("What has to be true of it:", all(&self.must_hold)),
            ("Examples:", all(&self.examples)),
        ] {
            let lines: Vec<String> = lines.into_iter().filter(|s| !s.is_empty()).collect();
            if !lines.is_empty() {
                let _ = write!(text, "{head}\n\n- {}\n\n", lines.join("\n- "));
            }
        }
        text.push_str("Write tests for all of this, where the project keeps its tests.");
        text
    }
}

/// The tests of something and the line that declares or exports it are no tasks of
/// their own: nobody can accept them alone, and the coder of the task before has
/// done them already, so that this one has nothing to change. The champion planned
/// them anyway, for one order of five.
fn joined(tasks: Vec<Task>) -> Vec<Task> {
    let mut all: Vec<Task> = Vec::new();
    let mut early: Vec<Task> = Vec::new();
    for task in tasks {
        if task.belongs_to_another() {
            match all.last_mut() {
                Some(before) => before.take_in(task),
                None => early.push(task),
            }
        } else {
            all.push(task);
        }
    }
    // Nothing but tests was ordered, or a declaration came first.
    let mut early = early.into_iter();
    if all.is_empty() {
        all.extend(early.next());
    }
    if let Some(first) = all.first_mut() {
        early.for_each(|task| first.take_in(task));
    }
    all
}

/// A text on one line.
pub(crate) fn line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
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
                PhaseEnded::Answered { text, .. } => read(&text, order),
            };
            let failed = next.is_err();
            event = Some(match next {
                Ok(Read::Questions(mut questions)) => {
                    for asked in &mut questions {
                        asked.text = self.clean(&asked.text);
                        for words in &mut asked.suggestions {
                            *words = self.clean(words);
                        }
                    }
                    Event::PlanAsked { mission, questions }
                }
                Ok(Read::Tasks(summary, mut tasks)) => {
                    for task in &mut tasks {
                        task.title = self.clean(&task.title);
                        task.prompt = self.clean(&task.prompt);
                    }
                    Event::PlanMade {
                        mission,
                        summary: self.clean(&summary),
                        tasks,
                    }
                }
                // what can't be read is quoted in it
                Err(why) => Event::PlanFailed {
                    mission,
                    why: self.clean(&why),
                },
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
        let open = (format!("plan-{name}"), at, sha);
        let ended = self.read_in(open, by(order.mission), looking(order), control)?;
        Ok(match ended {
            PhaseEnded::Answered { text, .. } => Some(text),
            PhaseEnded::Stopped { .. } => None,
            // It was still reading, or said nothing. It can plan all the same.
            PhaseEnded::Unmeasured { .. } => Some(order.found.clone()),
        })
    }

    /// One call with the read-only tools, in a folder of its own with the files as
    /// they are in that snapshot.
    pub(crate) fn read_in(
        &mut self,
        (about, at, sha): (String, i64, Sha),
        attempt: AttemptId,
        text: String,
        control: &mut ControlPoint,
    ) -> Result<PhaseEnded> {
        fs::create_dir_all(self.worktrees).map_err(|source| DriveError::Io {
            what: "creating the worktree directory",
            source,
        })?;
        // What a program that was killed in the middle has left about the same thing.
        // It is a copy of a snapshot that nobody writes to, and the new one has a name
        // of its own, so one that can't be removed is not in the way.
        let about = format!("{about}-");
        for left in fs::read_dir(self.worktrees).into_iter().flatten().flatten() {
            let name = left.file_name();
            let number = name.to_str().and_then(|name| name.strip_prefix(&about));
            if number.is_some_and(|n| n.parse::<i64>().is_ok()) {
                let _ = self.repo.adopt_worktree(&left.path(), &sha).close();
            }
        }
        let worktree = self
            .repo
            .open_worktree(&self.worktrees.join(format!("{about}{at}")), &sha)?;
        let ended = Workspace::open(worktree.path())
            .map_err(|source| DriveError::Io {
                what: "opening the CTO's workspace",
                source,
            })
            .and_then(|workspace| {
                let workspace = workspace.watching(control.watch());
                let limits = Limits {
                    rounds: self.limits.rounds.min(ROUNDS),
                    ..crate::reads(self.limits)
                };
                let head = Head::Engineering;
                self.call(
                    head,
                    attempt,
                    text,
                    &workspace,
                    Tier::Read,
                    None,
                    limits,
                    control,
                )
            });
        worktree.close()?;
        ended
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
        let by = by(order.mission);
        self.fill_in(Head::Engineering, schema, by, text, thinking, control)
    }

    /// One call without tools, whose answer has this shape.
    ///
    /// # Errors
    ///
    /// [`DriveError`] if the log fails. A model that fails is no error here.
    pub fn fill_in(
        &mut self,
        head: Head,
        schema: Schema,
        attempt: AttemptId,
        text: String,
        thinking: Option<Thinking>,
        control: &mut ControlPoint,
    ) -> Result<PhaseEnded> {
        let mut limits = self.limits;
        limits.sampling.thinking = thinking;
        self.call(
            head,
            attempt,
            text,
            &NoTools::for_head(head),
            Tier::NoTools,
            Some(schema),
            limits,
            control,
        )
    }

    #[expect(clippy::too_many_arguments, reason = "two callers, a few lines away")]
    fn call(
        &mut self,
        head: Head,
        attempt: AttemptId,
        text: String,
        tools: &dyn Tools,
        ceiling: Tier,
        schema: Option<Schema>,
        limits: Limits,
        control: &mut ControlPoint,
    ) -> Result<PhaseEnded> {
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
            .run(head, attempt, schema, &mut body, control, &mut journal);
        journal.into_result()?;
        Ok(ended)
    }
}

/// What the CTO's calls about an order are filed under.
fn by(mission: MissionId) -> AttemptId {
    AttemptId::at(mission.born())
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

/// Whether the operator said how many tasks they want: a number, or "own" and
/// the like, shortly before the word. A model that is asked for their number
/// sometimes gives its own, and "this task" or "Python 3" is none.
fn speaks_of_tasks(order: &Order) -> bool {
    const COUNTS: [&str; 17] = [
        "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "single",
        "own", "separate", "another", "extra", "last", "final",
    ];
    let counts = |w: &&str| COUNTS.contains(w) || w.parse::<u32>().is_ok();
    let names = |w: &str| ["task", "step", "part"].contains(&w.trim_end_matches('s'));
    let replies = order.said.iter().filter_map(|said| match said {
        Said::Replied(words) => Some(words.as_str()),
        _ => None,
    });
    replies.chain([order.text.as_str()]).any(|text| {
        let text = text.to_lowercase();
        let words: Vec<&str> = text
            .split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .collect();
        // "3 tasks", "three small tasks", "one qa task"
        let mut each = words.iter().enumerate();
        each.any(|(at, w)| names(w) && words[at.saturating_sub(2)..at].iter().any(counts))
    })
}

/// What the operator hears when the plan has another number of tasks than they
/// asked for. Without it they only see that nobody listened (2027-01-01: three
/// tasks and a last one for QA were asked for, and the plan had two).
fn another_number(wanted: usize, tasks: usize, why: &str) -> Option<String> {
    if wanted == 0 || wanted == tasks {
        return None;
    }
    let why = line(why);
    let why = if wanted > MOST_TASKS && tasks == MOST_TASKS {
        format!(" A plan has {MOST_TASKS} at most.")
    } else if why.is_empty() {
        " The CTO does not say why: press Change the plan and ask.".to_owned()
    } else {
        format!(" {why}")
    };
    let has = if tasks == 1 {
        "this is 1".to_owned()
    } else {
        format!("these are {tasks}")
    };
    Some(format!("You asked for {wanted} tasks, and {has}.{why}"))
}

/// The model's answer, or why it is no plan, as a sentence for the operator.
fn read(text: &str, order: &Order) -> std::result::Result<Read, String> {
    let answer: Answer = serde_json::from_str(text.trim())
        .map_err(|e| format!("The plan came in a form that can't be read: {e}."))?;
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
    if may_ask(order) && !questions.is_empty() {
        return Ok(Read::Questions(questions));
    }
    let wanted = usize::try_from(answer.tasks_asked_for).unwrap_or(0);
    let wanted = if speaks_of_tasks(order) { wanted } else { 0 };
    // How the operator wants it cut is how it is cut.
    let tasks = if wanted == 0 {
        joined(answer.tasks)
    } else {
        answer.tasks
    };
    let tasks: Vec<Planned> = tasks
        .into_iter()
        .filter(|t| !t.title.trim().is_empty())
        .take(MOST_TASKS)
        .map(|t| Planned {
            title: line(&t.title),
            prompt: t.prompt(),
            level: u8::try_from(t.level.clamp(1, 10)).unwrap_or(1),
        })
        .collect();
    if tasks.is_empty() {
        return Err("It came back without a single task.".to_owned());
    }
    let mut summary = line(&answer.summary);
    if let Some(told) = another_number(wanted, tasks.len(), &answer.why_another_number) {
        let _ = write!(summary, " {told}");
    }
    Ok(Read::Tasks(summary.trim().to_owned(), tasks))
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
         Then write the order down as tasks, in the order in which they are done. As few as it \
         takes, and one is fine: a task is something that the operator can accept or refuse on \
         its own. New code, its tests, and the lines in other files that declare it or use it \
         are one task.\n\n\
         But what the operator says about the tasks comes before all of that: how many there \
         are, what goes into which, and in what order. Then cut it exactly like they say, also \
         where you would do it in another way. Every task has to change something, and QA reads \
         each of them by itself already. So when the operator wants everything checked at the \
         end, make the last task one that writes tests for how all of it works together.\n\n\
         `tasks_asked_for` is how many tasks the operator asked for in their own words, all of \
         them counted. It is 0 when they said nothing about that, which is nearly always. \
         `why_another_number` is empty, unless you have another number of tasks than that. Then \
         it is one plain sentence to the operator that says why.\n\n\
         Each task:\n\n\
         - `title`: one short line that says what will be there afterwards.\n\
         - `parts`: the places that change. For each the `file`; the `kind`, which is `tests` for \
           anything that only tests, `declaration` for a line that only makes something known \
           (`mod`, `export`, `import`, a name in a list), `code` for what does the work, and \
           `other` for the rest; the `name` of the function or whatever it is there, with what \
           goes in and what comes out; and in `gives` one sentence about what somebody gets from \
           it. Not how it works. The coder sees this, the order and the repository, but not the \
           other tasks.\n\
         - `must_hold`: one sentence each that is true of the finished work and can be checked, \
           also for the odd cases. \"A name of nothing but spaces is refused\" is one. \"First trim \
           the name, then look at its length\" is not: that is a step, and how it is done is the \
           coder's to find out. They have more time to think than you.\n\
         - `examples`: what goes in and what comes out, with real values that you have checked \
           against the order. Leave out an example that you are not sure of.\n\
         - `level`: how hard it is, from 1 (a line or two) to 10 (few people could do it).\n\n\
         `they_will_get` is for the operator, who reads it before anybody starts and then says yes \
         or no. Nothing of it exists yet, and nobody has begun: one or two plain sentences that \
         start with \"You will get\", and whatever you decided that the order left open. They may \
         not be a programmer.\n",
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
