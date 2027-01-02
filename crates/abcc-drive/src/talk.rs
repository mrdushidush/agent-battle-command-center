//! The CTO about a task that is stuck: what went wrong, and what the crew should
//! be told before it goes on.
//!
//! Two calls for each thing the operator says, like in [`crate::plan`]. In the
//! first the CTO reads the work as the crew left it, with read-only tools. In the
//! second it answers in a fixed shape: some sentences for the operator, and what
//! the crew would be told. It only proposes. The crew goes on when the operator
//! agrees.

use std::fmt::Write as _;

use serde::Deserialize;

use abcc_core::event::{Event, Logged};
use abcc_core::outcome::Outcome;
use abcc_core::seq::{AttemptId, TaskId};
use abcc_core::talk::{Line, Talk};
use abcc_engine::control::ControlPoint;
use abcc_engine::head::Head;
use abcc_engine::provider::{Schema, Thinking};
use abcc_engine::turn::PhaseEnded;
use abcc_vcs::{Sha, checkpoint_ref};

use crate::plan::{Planner, line};
use crate::{DriveError, RUNGS_PAGE, Result, order_of, said_since};

/// What the crew has changed is worth reading, but a large change would leave no
/// room for anything else. The files themselves are there to look into.
const MOST_OF_A_CHANGE: usize = 12_000;
const MOST_OF_A_CHECK: usize = 4_000;
const MOVED: &str = "## The project has changed since then";
/// How the crew got stuck shows in what it did last.
const LAST_STEPS: usize = 12;

/// `notes` is first for the reason it is in a plan: this is where it thinks.
///
/// `it_is` comes before the words for the operator, so that the words fit to it.
/// What the crew is told is lists here too, because a text invites a recipe.
macro_rules! answer {
    ($done:literal) => {
        Schema {
            name: "answer",
            json: concat!(
                r#"{
  "type": "object",
  "additionalProperties": false,
  "required": ["notes", "it_is", "to_the_operator", "the_crew_should", "must_hold", "examples"],
  "properties": {
    "notes": { "type": "string" },
    "it_is": { "type": "string", "enum": [""#,
                $done,
                r#"", "to_be_changed", "for_the_operator_to_decide"] },
    "to_the_operator": { "type": "string" },
    "the_crew_should": { "type": "array", "maxItems": 8, "items": { "type": "string" } },
    "must_hold": { "type": "array", "maxItems": 12, "items": { "type": "string" } },
    "examples": { "type": "array", "maxItems": 12, "items": { "type": "string" } }
  }
}"#
            ),
        }
    };
}
const ANSWER: Schema = answer!("done");
/// Where it can't say "done" alone. Told of it in words only, it went on saying that
/// the operator can close the task.
const ANSWER_WHEN_MOVED: Schema = answer!("done_but_it_does_not_fit_any_more");

#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    it_is: String,
    to_the_operator: String,
    #[serde(default)]
    the_crew_should: Vec<String>,
    #[serde(default)]
    must_hold: Vec<String>,
    #[serde(default)]
    examples: Vec<String>,
}

impl Answer {
    /// What the crew would be told. Nothing as long as it says nothing that the
    /// crew should do: what must hold alone is no reason to go on.
    fn proposal(&self) -> String {
        let all = |lines: &[String]| -> Vec<String> {
            let lines = lines.iter().map(|s| line(s));
            lines.filter(|s| !s.is_empty()).collect()
        };
        let todo = all(&self.the_crew_should);
        if todo.is_empty() {
            return String::new();
        }
        let mut parts = Vec::new();
        for (head, lines) in [
            ("What to do now:", todo),
            ("What has to be true of it:", all(&self.must_hold)),
            ("Examples:", all(&self.examples)),
        ] {
            if !lines.is_empty() {
                parts.push(format!("{head}\n\n- {}", lines.join("\n- ")));
            }
        }
        parts.join("\n\n")
    }

    /// Done, and nothing to tell the crew. With something left to do it is not done,
    /// whatever it says.
    fn is_done(&self, proposal: &str) -> bool {
        self.fits_not() || self.it_is == "done" && proposal.is_empty()
    }

    /// The crew can't go on with this work, so there is nothing to tell it either. The
    /// real model told it that no changes are needed.
    fn fits_not(&self) -> bool {
        self.it_is == "done_but_it_does_not_fit_any_more"
    }
}

impl Planner<'_> {
    /// Answer what the operator said last in this talk, and put the answer on the
    /// log, or why there is none. When the operator stops it, nothing is added.
    ///
    /// # Errors
    ///
    /// [`DriveError`] if the log or git fails. A model that fails is no
    /// error here: the talk then says so, and the operator can ask again.
    pub fn talk(&mut self, talk: &Talk, control: &mut ControlPoint) -> Result<()> {
        let (about, turn) = (talk.task, talk.turn);
        let attempt = AttemptId::at(turn);
        let (so_far, sha) = self.how_it_stands(about)?;
        let text = looking(&so_far, talk);
        let at = self.store.head()?.get();
        let open = (format!("talk-{about}"), at, sha);
        let found = match self.read_in(open, attempt, text, control)? {
            PhaseEnded::Answered { text, .. } => text,
            PhaseEnded::Stopped { .. } => return Ok(()),
            // It was still reading, or said nothing. What it was given at the start
            // is enough for an answer.
            PhaseEnded::Unmeasured { .. } => talk.found.clone(),
        };
        let usual = self.limits.sampling.thinking;
        let form = if so_far.contains(MOVED) {
            ANSWER_WHEN_MOVED
        } else {
            ANSWER
        };
        let mut event = None;
        for thinking in [Some(Thinking::Off), usual] {
            let text = answering(&so_far, talk, &found);
            let next =
                match self.fill_in(Head::Engineering, form, attempt, text, thinking, control)? {
                    PhaseEnded::Stopped { .. } => return Ok(()),
                    PhaseEnded::Unmeasured { why, .. } => Err(why.to_string()),
                    PhaseEnded::Answered { text, .. } => read(&text),
                };
            let failed = next.is_err();
            event = Some(match next {
                Ok(Said {
                    text,
                    proposal,
                    done,
                }) => Event::TalkAnswered {
                    task: about,
                    turn,
                    text: self.clean(&text),
                    proposal: self.clean(&proposal),
                    done,
                },
                Err(why) => Event::TalkFailed {
                    task: about,
                    turn,
                    // what can't be read is quoted in it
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

    /// Without passwords and keys, for the log.
    pub(crate) fn clean(&self, text: &str) -> String {
        self.secrets.scrub(text).text.into_string()
    }

    /// Everything that is known about the task, in words, and the work it left.
    fn how_it_stands(&mut self, task: TaskId) -> Result<(String, Sha)> {
        let row = self.store.task(task)?.ok_or(DriveError::NoSuchTask(task))?;
        let history = self.store.task_history(task)?;

        let mut text = format!("## The task\n\n{}\n\n{}\n", row.title, row.prompt);
        if let Some(words) = order_of(self.store, &row)? {
            let _ = write!(
                text,
                "\n## What the operator ordered, in their own words\n\n{words}\n\n\
                 The task above is one part of that.\n"
            );
        }
        let since = said_since(self.store, task)?;
        if !since.is_empty() {
            let _ = write!(
                text,
                "\n## What the crew was told about this task since then, the newest last\n\n{}\n",
                since.join("\n\n")
            );
        }
        let asked = history.iter().rev().find_map(|l| match &l.event {
            Event::OperatorPrompted { question, .. } => Some(question),
            _ => None,
        });
        if let Some(question) = asked {
            let _ = write!(
                text,
                "\n## Why the crew stopped\n\n{}\n",
                clipped(question, MOST_OF_A_CHECK)
            );
        }
        let tries: Vec<AttemptId> = history
            .iter()
            .filter(|l| matches!(l.event, Event::AttemptStarted { .. }))
            .map(|l| AttemptId::at(l.seq))
            .collect();
        let shas: Vec<&str> = history.iter().filter_map(taken).collect();
        let sha = |raw: &&str| Sha::parse(raw).ok();
        let (from, to) = (shas.first().and_then(sha), shas.last().and_then(sha));
        text += &self.last_try(&tries, to.as_ref())?;

        if let (Some(from), Some(to)) = (from, to) {
            let patch = self.repo.patch_between(&from, &to)?;
            let patch = match patch.trim() {
                "" => "Nothing. The files are as they were before this task.".to_owned(),
                patch => format!("```diff\n{}\n```", clipped(patch, MOST_OF_A_CHANGE)),
            };
            let _ = write!(
                text,
                "\n## What all tries together have changed for this task so far\n\n\
                 It is in the files in front of you, right or wrong, and the next try goes on from \
                 there.\n\n{patch}\n"
            );
            let moved = self.repo.conflicts(&from, &to)?;
            if !moved.is_empty() {
                let _ = write!(
                    text,
                    "\n{MOVED}\n\n\
                     Other work was put into the project in the meantime, and it changed {} in the \
                     same place. So this work can't be put into the project any more, also when it \
                     is right. For that the operator has a button, Do it again: the crew then makes \
                     the same once more, on what is in the project now.\n",
                    moved.join(", ")
                );
            }
            return Ok((text, to));
        }
        // It got stuck before it had begun. Then the project is what there is.
        let at = self.store.head()?.get();
        let name = row.mission.to_string();
        let sha = self.repo.checkpoint(
            &checkpoint_ref(&name, at),
            &format!("abcc talk {task} {at}"),
        )?;
        Ok((text, sha))
    }

    /// What the crew did last, what it said, and what the checks said.
    fn last_try(&self, tries: &[AttemptId], now: Option<&Sha>) -> Result<String> {
        let Some(last) = tries.last() else {
            return Ok(String::new());
        };
        let mut steps: Vec<String> = Vec::new();
        let mut report = String::new();
        self.within(*last, |event| match event {
            Event::ToolCallEnded {
                tool, exit, output, ..
            } => {
                let output = output.as_ref().map_or("", |o| o.as_str());
                let first = clipped(output.lines().next().unwrap_or_default(), 200);
                let failed = exit.is_some_and(|exit| exit != 0);
                let failed = if failed { " (it failed)" } else { "" };
                steps.push(format!("- {tool}: {first}{failed}"));
            }
            Event::ClaimRecorded { claim, .. } if claim.by == Head::Builders.to_string() => {
                report = claim.text;
            }
            _ => {}
        })?;
        let mut text = String::new();
        let steps = &steps[steps.len().saturating_sub(LAST_STEPS)..];
        for (head, what) in [
            ("The last steps of the crew", steps.join("\n")),
            (
                "What the coder said at the end, which can be wrong",
                clipped(&report, MOST_OF_A_CHECK),
            ),
            ("What the checks said", self.checks(tries, now)?),
        ] {
            if !what.trim().is_empty() {
                let _ = write!(text, "\n## {head}\n\n{}\n", what.trim());
            }
        }
        Ok(text)
    }

    /// What the checks said last, and whether that was about the files as they are
    /// now. They stop at the first one that says no, and for a try that changed
    /// nothing that is the one which looks for a change. What the others said
    /// before that still counts then. In a try that was stopped none of them ran.
    fn checks(&self, tries: &[AttemptId], now: Option<&Sha>) -> Result<String> {
        let mut text = String::new();
        for attempt in tries.iter().rev() {
            let mut all: Vec<Outcome> = Vec::new();
            self.within(*attempt, |event| {
                if let Event::RungRecorded { outcome, .. } = event {
                    all.push(outcome);
                }
            })?;
            let Some(files) = all.iter().find_map(|o| match o {
                Outcome::Measured(m) => Some(&m.sha),
                Outcome::Unmeasured { .. } => None,
            }) else {
                continue;
            };
            let (rung, fault) = all
                .iter()
                .find_map(|o| Some((o.rung(), o.fault()?)))
                .unzip();
            if rung != Some(CHANGED) || !text.is_empty() {
                text += if self.is_still(files, now) {
                    "This is about the files as they are now. "
                } else {
                    "The files were changed after this, so it may not be true any more. "
                };
            }
            match rung.zip(fault) {
                None => text += "No check said no.",
                Some((rung, fault)) => {
                    let fault = clipped(fault, MOST_OF_A_CHECK);
                    let _ = write!(text, "{}\n\n{fault}\n\n", asks(rung));
                }
            }
            if rung != Some(CHANGED) {
                return Ok(text);
            }
        }
        text += "The project's tests have never run on this work, so nobody knows yet whether \
                 it is right.";
        Ok(text)
    }

    /// Whether nothing was changed since this snapshot.
    fn is_still(&self, then: &str, now: Option<&Sha>) -> bool {
        let (Ok(then), Some(now)) = (Sha::parse(then), now) else {
            return false;
        };
        then == *now || matches!(self.repo.changed_between(&then, now), Ok(c) if c.is_empty())
    }

    /// Everything that is on the log about this try.
    fn within(&self, attempt: AttemptId, mut each: impl FnMut(Event)) -> Result<()> {
        let mut since = attempt.born();
        loop {
            let page = self.store.read_from(since, RUNGS_PAGE)?;
            let Some(last) = page.last() else {
                return Ok(());
            };
            since = last.seq;
            for logged in page {
                if logged.event.attempt() != Some(attempt) {
                    continue;
                }
                if matches!(logged.event, Event::AttemptEnded { .. }) {
                    return Ok(());
                }
                each(logged.event);
            }
        }
    }
}

fn taken(logged: &Logged) -> Option<&str> {
    match &logged.event {
        Event::CheckpointTaken { sha, .. } => Some(sha),
        _ => None,
    }
}

/// The check that looks for a change.
const CHANGED: &str = "structural";

/// What a check is about. The names mean nothing to somebody who did not build it.
fn asks(rung: &str) -> &str {
    match rung {
        // 2027-01-02: the work was done in the first try, the second found nothing left to
        // do, and the CTO took the refusal for work that was never saved.
        CHANGED => {
            "Did the last try change any file? This only compares the files before and after the \
             last try, and what earlier tries did is still there. So it does not say whether the \
             work is right or wrong:"
        }
        "acceptance" => "Do the project's tests pass?",
        "standard" => "Does the work follow the project's own rules?",
        "veto" => "Does the work get around the tests instead of passing them?",
        other => other,
    }
}

/// The beginning and the end. What a compiler or a test says is at one of them.
fn clipped(text: &str, most: usize) -> String {
    let count = text.chars().count();
    if count <= most {
        return text.to_owned();
    }
    let half = most / 2;
    let head: String = text.chars().take(half).collect();
    let tail: String = text.chars().skip(count - half).collect();
    format!(
        "{head}\n[… {} characters left out …]\n{tail}",
        count - 2 * half
    )
}

/// What the operator hears, and what they can say yes to.
struct Said {
    text: String,
    proposal: String,
    done: bool,
}

/// The model's answer, or why it is none, for the operator.
fn read(text: &str) -> std::result::Result<Said, String> {
    let answer: Answer = serde_json::from_str(text.trim())
        .map_err(|e| format!("The answer came in a form that can't be read: {e}."))?;
    let said = answer.to_the_operator.trim();
    if said.is_empty() {
        return Err("The answer was empty.".to_owned());
    }
    let proposal = if answer.fits_not() {
        String::new()
    } else {
        answer.proposal()
    };
    Ok(Said {
        text: said.to_owned(),
        done: answer.is_done(&proposal),
        proposal,
    })
}

fn said_so_far(talk: &Talk) -> String {
    let mut text = String::new();
    for (at, said) in talk.said.iter().enumerate() {
        let _ = match said {
            Line::Operator(words) if words.trim().is_empty() => {
                let words = if at == 0 {
                    "What went wrong?"
                } else {
                    "Please try that again."
                };
                writeln!(text, "\nThe operator: {words}")
            }
            Line::Operator(words) => writeln!(text, "\nThe operator: {}", words.trim()),
            Line::Cto {
                text: words,
                proposal,
            } if proposal.is_empty() => {
                writeln!(text, "\nYou: {words}")
            }
            Line::Cto {
                text: words,
                proposal,
            } => writeln!(
                text,
                "\nYou: {words}\n\nYou proposed to tell the crew:\n\n{proposal}"
            ),
            Line::Failed(_) => writeln!(text, "\nYou: (no answer came)"),
        };
    }
    format!("\n## You and the operator talk about it\n{text}")
}

/// What the operator said last, once more and at the very end. 2027-01-02: asked for
/// something new, the champion answered that everything in the task was done.
fn wish(talk: &Talk) -> String {
    // Without words they only want the last ones tried again.
    let open = talk.said.iter().rev();
    let mut open = open.take_while(|said| !matches!(said, Line::Cto { .. }));
    let last = open.find_map(|said| match said {
        Line::Operator(words) if !words.trim().is_empty() => Some(words.trim()),
        _ => None,
    });
    match last {
        None => String::new(),
        Some(words) => format!(
            "\nThe last thing the operator said is this:\n\n> {}\n\n\
             It is about this task and what was made for it, unless they name something else. \
             What they want there belongs to the task from now on, also when it is new and the \
             task above says nothing about it, and also when everything else is done.\n",
            words.replace('\n', "\n> ")
        ),
    }
}

fn looking(so_far: &str, talk: &Talk) -> String {
    let mut text = so_far.to_owned() + &said_so_far(talk);
    if !talk.found.trim().is_empty() {
        let _ = write!(
            text,
            "\n## What you found when you looked before\n\n{}\n\nThat was before the operator \
             said the last thing. Look again where it does not tell you enough.\n",
            talk.found.trim()
        );
    }
    text.push_str(
        "\n## What is wanted from you now\n\n\
         The crew is stuck on this task, and the operator wants to know why before it goes on. \
         The files in front of you are the work as the crew left it. Find out what really went \
         wrong. Open the files first: the places that the checks name, and what was changed. \
         What stands above is only a report, and a guess from it is often wrong. Then work it out \
         with the real values. The code can be wrong, and so can a test that the crew wrote \
         itself, and so can the task: it may ask for two things that can't both be true, or leave \
         out the one thing that matters. It can also be that the last try had nothing left to do. \
         Say that only if everything that was asked for is in the files, comes out right with \
         real values, and no test above says no. Read no more than you need for that, and then \
         stop asking for tools.\n\n\
         Write down in 20 lines at most what goes wrong, in which file and function, how you know, \
         and what has to be different. If the operator asked something, find the answer to that, \
         and if they want something, find out whether the files do it already. Write no code.\n",
    );
    text + &wish(talk)
}

/// What it means that the task is done, and how the operator brings it to its end then.
/// 2027-01-02: asked to close one, the CTO said three times that it can be closed, and
/// not how.
fn when_done(so_far: &str) -> (&'static str, &'static str) {
    if so_far.contains(MOVED) {
        (
            "`done_but_it_does_not_fit_any_more`: everything that was asked for is there and \
             right, and no test says no. But the same place in the project was changed since then, \
             so the task can't be closed with this work, however right it is.",
            "Say that it is right, that it can't be closed like this all the same, and why. What \
             helps is the button Do it again, right under your answer: tell them to press it. You \
             can't press it for them.",
        )
    } else {
        (
            "`done`: everything that was asked for is there and right, in the task and in this \
             talk, and no test says no. Nobody has to change anything any more.",
            "Say that it is done and why the crew got stuck all the same. Right under your answer \
             they then see a button, Close it as done. It lets the checks run once more over \
             everything, and closes the task if they agree. When they want it closed, tell them to \
             press it. You can't press it for them.",
        )
    }
}

fn answering(so_far: &str, talk: &Talk, found: &str) -> String {
    let found = match found.trim() {
        "" => "(You did not get to the end of looking around.)",
        found => found,
    };
    let (done, and_then) = when_done(so_far);
    format!(
        "{so_far}{}\n## What you found in the work\n\n{found}\n\n\
         ## What is wanted from you now\n\n\
         `notes` is yours, and nobody reads it. If something is still open, settle it there, in a \
         few lines.\n\n\
         `it_is` says how the task stands:\n\n\
         - {done}\n\
         - `to_be_changed`: something is wrong or missing, and the crew can put it right.\n\
         - `for_the_operator_to_decide`: it depends on something that only the operator can say.\n\n\
         `to_the_operator` is your answer to what they said last, in two to five plain sentences. \
         They may not be a programmer, so say what goes wrong for somebody who uses it, and not \
         which line it is in. Be honest: say so if you are not sure, if the task itself was the \
         trouble, or if what they want will not work. You only talk: you change nothing yourself, \
         so don't say that you will.\n\n\
         Two answers leave the three lists empty. When only the operator can decide something, \
         like which one of two things is right that can't both be true, ask them that one \
         question, and wait for what they say. And when it is done, there is nothing to tell the \
         crew. {and_then}\n\n\
         The other three are what the crew is told when it goes on. The operator reads them first \
         and then says yes or no, so they have to fit to your answer. The crew also sees the task \
         from above, and where the two differ, this counts. What it was told since then it does \
         not see any more: take over from there, and from your last proposal, whatever is still \
         right.\n\n\
         - `the_crew_should`: what to do now, starting from the work that is there. One sentence \
           for each thing, with the file and the name of what it is about. Say what has to be \
           different, and not how to program it.\n\
         - `must_hold`: one sentence each that is true of the finished work and can be checked.\n\
         - `examples`: what goes in and what comes out, with real values that you have checked. \
           Leave out an example that you are not sure of.\n{}",
        said_so_far(talk),
        wish(talk)
    )
}
