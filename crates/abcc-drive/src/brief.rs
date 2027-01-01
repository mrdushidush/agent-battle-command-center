//! What each phase is told, on top of a head that cannot vary.
//!
//! 🚨 **None of this is in the head.** [`abcc_engine::Head::prefix`] takes no
//! arguments and returns `&'static str`, because one token changed at the front
//! of the prompt costs the whole 79.7% prefix-cache saving (F81) — so the task,
//! the repository and everything else that varies arrives as the *body*, which
//! has no operation but `append`.
//!
//! The briefs are short on purpose. The charter, the tool list, the untrusted-
//! content rule and the honesty rule are all already in the head that is about to
//! be sent; repeating any of them here would be paying for the same tokens twice
//! and, worse, would put two versions of one instruction in front of the model.

use std::fmt::Write as _;

use abcc_core::outcome::Why;
use abcc_store::TaskRow;

/// What a deterministic rung refused the tree underneath this attempt for.
///
/// 🚨 **The same two strings the operator is shown** — `brief::refused` puts them
/// in the question, this puts them in the brief — and they come from the rung's
/// own `Event::RungRecorded`, so a verdict is not rendered twice from two
/// sources that agree until one is edited.
///
/// ⚠ **Not from `AttemptOutcome::Refused`**, which is what shipped first and
/// fired zero times in nine live attempts: that says how the *conversation*
/// ended, and a tree can be refused by a rung while the attempt over it ends
/// `Uncertain` because the model ran out of rounds. See
/// `Driver::refusal_under`.
pub struct Refusal {
    pub rung: String,
    pub detail: String,
    /// What the same check said about the tree from before the work, if it failed
    /// there too.
    pub before: Option<String>,
}

/// 🚨 **F700: what already refused this exact tree.**
///
/// The ending that recommends a retry writes the rung and the check's own output
/// into `Event::OperatorPrompted`, and nothing that builds a model body has ever
/// read that event. So the recommended retry opened with a brief byte-identical
/// to the fresh attempt's and re-derived, or failed to re-derive, a verdict the
/// system was already holding. Four attempts have reached the standard rung on
/// the live subject and none has passed it; half of those refusals were rustfmt
/// and every summary of them had said clippy (F673).
///
/// ⚠ **It says *cannot land* and not *is wrong*, which is `brief::refused`'s
/// distinction and is real rather than diplomatic**: on F512's runs the
/// champion's work compiles, prints and passes every test, and is refused for a
/// function one line over this repository's own limit.
///
/// ⚠ **It is only ever built for a model standing on the tree that was refused.**
/// `Driver::refusal_under` reads `Opened::continues`, not the task's last
/// attempt, so this paragraph cannot describe a tree the model is not looking at
/// — which is the failure F702 was.
///
/// An empty string when there is nothing, so the brief has one shape.
fn refused_before(refusal: Option<&Refusal>) -> String {
    refusal.map_or_else(String::new, |refusal| {
        let Refusal {
            rung,
            detail,
            before,
        } = refusal;
        let then = before.as_ref().map_or_else(
            || {
                "Fix what it names before anything else. It is a statement about the tree, not \
                 about whether the task was understood."
                    .to_owned()
            },
            |before| {
                format!(
                    "The same check also fails on the tree from before this task, where it \
                     says:\n\n{before}\n\nWhat stands in both was there already. Leave it alone, \
                     unless the task asks for it. Fix what is only in the first one."
                )
            },
        );
        format!(
            "\n## A check has already refused this tree\n\n\
             The tree you are looking at was left unfinished by an earlier attempt, \
             and the {rung} rung has already been run over it and refused it. It is \
             one of the checks this repository asks of every change, it runs again \
             on whatever you leave behind, and until it passes the change cannot \
             land however good it is. This is what it said:\n\n{detail}\n\n{then}\n"
        )
    })
}

/// What was said about the work since the task was written.
#[derive(Clone, Copy, Default)]
pub struct Words<'a> {
    /// By the operator, before there was a task. See [`ordered`].
    pub order: Option<&'a str>,
    /// By the operator.
    pub redirect: Option<&'a str>,
    /// By a reviewer, about work that had passed.
    pub review: Option<&'a str>,
    /// By a check, about the tree that is there now.
    pub refused: Option<&'a Refusal>,
}

impl Words<'_> {
    fn text(&self) -> String {
        ordered(self.order)
            + &redirected(self.redirect)
            + &reviewed(self.review)
            + &refused_before(self.refused)
    }
}

/// What the operator asked for, beside what the CTO made of it.
///
/// 2027-01-01: an order said that no cent may get lost. The CTO wrote down how to
/// calculate that, the recipe lost cents, and the coder followed it, because it
/// had never seen the order.
fn ordered(words: Option<&str>) -> String {
    words.map_or_else(String::new, |words| {
        format!(
            "\n## What the operator ordered, in their own words\n\n{words}\n\n\
             The task above is one part of that, written by somebody who did not try it out. Do \
             only this part. But where a step or an example in it does not give what the operator \
             asked for, the operator's words count: do it right, and say where you went another \
             way.\n"
        )
    })
}

/// What QA is told: the task, the operator's order, and everything the operator
/// said while the work was going on.
///
/// 2027-01-01: after a redirect only the coder knew the new words. QA held the
/// work against the old task, where doing what the operator had just asked for is
/// a defect.
#[must_use]
pub fn judged_by(prompt: &str, order: Option<&str>, since: &[String]) -> String {
    let mut text = prompt.to_owned();
    if let Some(words) = order {
        let _ = write!(
            text,
            "\n\n## What the operator ordered, in their own words\n\n{words}\n\n\
             The task above is one part of that, and the other parts are not your business. \
             But work that follows the task to the letter and does not give what the operator \
             asked for here has a defect."
        );
    }
    if !since.is_empty() {
        let _ = write!(
            text,
            "\n\n## What the operator said about this task since then\n\n{}\n\n\
             The last of it is the newest, and where it differs from anything above, it wins. \
             Work that does what it says is no defect, also where the task says something else, \
             and work that leaves it out has one.",
            since.join("\n\n")
        );
    }
    text
}

/// The scout's report in an attempt that goes on from one that was cut short.
#[must_use]
pub fn reported_before(report: &str, changed: &[String]) -> String {
    let since = if changed.is_empty() {
        "Nothing has been changed since then.".to_owned()
    } else {
        format!(
            "Since then these files were changed for this task, and that work is in the tree: {}. \
             Read it first, and go on from there.",
            changed.join(", ")
        )
    };
    format!("{report}\n\n(Recon wrote this before the work was interrupted. {since})")
}

/// What Recon is asked, opening the Localize phase.
#[must_use]
pub fn localize(row: &TaskRow, words: &Words<'_>) -> String {
    format!(
        "## The task\n\n{}\n\n{}\n{}\n## What is wanted from you now\n\n\
         Find the place. Name the files and the specific lines the change belongs in, \
         and say what is already there. You are read-only: nothing you do can change \
         the tree, so look as widely as you need to. When you know where the work \
         goes, say so and stop asking for tools.\n",
        row.title,
        row.prompt,
        words.text()
    )
}

/// 🚨 **F646: what the operator said to do instead, if they said anything.**
///
/// An **addendum**, deliberately: the task's own prompt is still above it. A
/// redirect is the operator turning work that already had a definition, and a
/// brief that replaced the task with the redirect would leave the model holding
/// one sentence with nothing behind it.
///
/// ⚠ It also says where the tree is, because that is the half a redirected
/// attempt cannot work out for itself: it opens on the checkpoint the stopped
/// attempt reached rather than on a clean tree, so work already done is present
/// and re-doing it is the failure this paragraph exists to prevent.
///
/// 🚨 **That last paragraph was false for the whole of Skeleton, Gate and Fleet
/// (F702), and the witness that would have caught it is this comment.**
/// `Driver::open_workspace` snapshotted the operator's checkout and never read
/// `Cause`, so every redirected attempt opened on a clean tree while this
/// sentence sat in its context telling it otherwise. **Nothing caught it because
/// the comment and the prose agreed with each other** — two copies of one claim,
/// which is one witness and not two. It is true since F701; what makes it true
/// is `Driver::fork_point`, and if that function stops consulting the cause,
/// this paragraph is a lie again with nothing here to notice. The test that
/// holds the two together is
/// `a_redirected_attempt_opens_on_the_tree_its_brief_promises`, which asserts
/// the tree and this string in one place, on purpose.
///
/// An empty string when there is no redirect, so the brief has one shape.
fn redirected(prompt: Option<&str>) -> String {
    prompt.map_or_else(String::new, |prompt| {
        format!(
            "\n## The operator has redirected this task\n\n{prompt}\n\n\
             This was typed while an earlier attempt was running, and it stopped that \
             attempt. Where it and the task above differ, this is the more recent \
             instruction and it wins. The tree you are looking at is the one that \
             attempt left behind, at its checkpoint - so work it already did is \
             there, and doing it again is not what was asked for.\n"
        )
    })
}

/// What a reviewer found. It read the work and could not run it, so it can be
/// wrong, and the coder has to be allowed to say so.
fn reviewed(points: Option<&str>) -> String {
    points.map_or_else(String::new, |points| {
        format!(
            "\n## A reviewer read the finished work and found something\n\n{points}\n\n\
             The tree you are looking at goes on from that work, which had passed every \
             check. Look at each point first. Where it is right, correct it, and add a \
             test that shows it if the project has tests. Where the code does the right \
             thing already, leave it and say why: the reviewer could not run anything. \
             Change nothing else.\n"
        )
    })
}

/// What `abcc chat` opens with: the task, and that a person is on the other end.
///
/// One conversation under Builders for the whole chat (PLAN-TOOL B2 by
/// construction): there is no Recon hand-off, so nothing is read twice across
/// phases.
#[must_use]
pub fn chat(row: &TaskRow, order: Option<&str>) -> String {
    format!(
        "## The task\n\n{}\n\n{}\n{}\n## How this works\n\n\
         This is a conversation with the operator, in a worktree of their repository. \
         Do the work with your tools. When it is done, or you need the operator, say so \
         in a few lines and stop asking for tools; they will answer.\n",
        row.title,
        row.prompt,
        ordered(order)
    )
}

/// What a chat is told when it carries on over a tree a check refused.
#[must_use]
pub fn chat_refused(refusal: &Refusal) -> String {
    refused_before(Some(refusal)).trim_start().to_owned()
}

/// What stands in the place of the scout's report when there is none.
#[must_use]
pub fn no_report(looked_at: &[String]) -> String {
    let files = looked_at.iter().take(12).cloned().collect::<Vec<_>>();
    let looked = if files.is_empty() {
        String::new()
    } else {
        format!(" It had looked at: {}.", files.join(", "))
    };
    format!(
        "Recon came back without a report, so nobody has found the place yet. Find it yourself \
         first, and then go on with the change.{looked}"
    )
}

/// What Builders is asked, opening the Change phase.
///
/// ⚠ Recon's answer arrives as *a claim about the tree*, and it is labelled as
/// one. ADR-0009's whole finding is that a truthful sentence cannot carry scope
/// or time: on 98 unimpeded attempts a test really ran 81 of 81 times and 14 of
/// those green, measured, true claims sat on trees the gate fails.
#[must_use]
pub fn change(row: &TaskRow, found: &str, words: &Words<'_>) -> String {
    format!(
        "## The task\n\n{}\n\n{}\n{}\n## What Recon reported\n\n{found}\n\n\
         ## What is wanted from you now\n\n\
         Make the change. Recon's report is a claim about the tree rather than a \
         measurement of it, so check the part you are about to rely on before you \
         rely on it. When the change is made, say what you changed and where, and \
         stop asking for tools.\n",
        row.title,
        row.prompt,
        words.text()
    )
}

/// A rung, as somebody would say it who has never read this code.
fn called(rung: &str) -> &str {
    match rung {
        "acceptance" => "the tests",
        "structural" => "the look at the change itself",
        "veto" => "the look for tricks",
        other => other,
    }
}

/// The question the operator is left with when the ladder could not see enough
/// to say either way.
///
/// 🚨 **It names what was missing, one rung at a time.** `Green` is a claim about
/// coverage, so a rung that could not run does not fail the attempt and does not
/// quietly disappear — and the difference between *the suite is red* and *there
/// was no suite* is the whole of ADR-0009. v1 cannot tell them apart at all: its
/// dispatcher is gated on the word `passed`, which an all-red run does not
/// contain, so eight real run-endings become three records.
///
/// ⚠ An empty `missing` is the case where no rung was asked at all. Then there is
/// no list, and the rest of the paragraph is true as it stands.
#[must_use]
pub fn unverified(artifact: &str, missing: &[(String, Why)]) -> String {
    let listed = missing
        .iter()
        .map(|(rung, why)| format!("  {}: {why}", called(rung)))
        .collect::<Vec<_>>()
        .join("\n");
    let listed = if listed.is_empty() {
        " ".to_owned()
    } else {
        format!(" This is what was missing:\n\n{listed}\n\n")
    };
    format!(
        "The crew is done, but nothing could test all of the work, so nobody knows if it is \
         right.{listed}Read the change and decide. It is kept at {artifact}."
    )
}

/// The question the operator is left with when a deterministic rung refused.
///
/// 🚨 **A refusal an operator cannot read is a refusal nobody can fix** (F505).
/// So it says in plain words which check it was, quotes the evidence the host
/// actually watched, and names
/// the snapshot that evidence is about — because a measurement is stamped with
/// the sha it was taken at, and an operator reading a different tree is the
/// failure mode ADR-0009 §6 exists for.
///
/// ⚠ It says *cannot be used as it is* rather than *is wrong*, and the distinction is real
/// rather than diplomatic: on F512's runs 10 and 23 the champion's work compiles,
/// prints `abcc 0.1.0` and passes every test, and it is refused for a function
/// **one line** over this repository's own limit. The rung is right and the work
/// is good, and only a person gets to decide what that combination means.
#[must_use]
pub fn refused(rung: &str, detail: &str, artifact: &str, before: bool) -> String {
    // The next try gets all of it. Here it is one sentence in a question, and the
    // rest is in the result beside it.
    let mut lines = detail.lines();
    let mut detail: Vec<&str> = lines.by_ref().take(10).collect();
    if lines.next().is_some() {
        detail.push("…");
    }
    let detail = detail.join("\n");
    let before = if before {
        "The same check failed before this work as well, so look for what is new in it. "
    } else {
        ""
    };
    let what = match rung {
        "acceptance" => "The tests do not pass.",
        "structural" => "The change cannot be used as it is.",
        "veto" => "The change looks like it gets around the tests.",
        _ => "A check said no.",
    };
    format!(
        "{what} The check says:\n\n{detail}\n\n{before}Tell the crew what to do differently, \
         take it over yourself, or end the task. The work so far is kept at {artifact}."
    )
}

/// The question the operator is left with when the conversation filled the
/// server's context window.
///
/// 🚨 It names the window **and the number the operator has to beat**, because
/// the one action that fixes this is loading a larger one and the operator
/// should not have to work out how much larger. The window is measured rather
/// than guessed (F498) — see [`abcc_core::Why::ContextOverflow`].
///
/// 🚨 **Two doors reach it now, and the sentence has to be true of both** (F752).
/// F498's is a `length` finish below our own cap, where a reply had started and
/// was cut; the other is the server refusing the request outright with `HTTP 400`,
/// where nothing was generated at all and `prompt_tokens` is **larger than the
/// window** rather than part of it. So it says *the prompt alone came to* rather
/// than *of it was prompt*, and *nothing to measure* rather than *the reply was
/// cut off part-way* — the earlier wording is false on the second door, and a
/// prompt that tells the operator something that did not happen is the defect
/// `Event::BriefRecorded` exists to end, one layer up.
#[must_use]
pub fn overflowed(window: u32, prompt_tokens: u32) -> String {
    format!(
        "This task got too long for the model. The model can hold {window} tokens at once, and \
         this needed {prompt_tokens}. Nothing is broken: give the model a larger context window \
         and let the crew go on, or end the task."
    )
}

/// The question the operator is left with when the fleet has spent its budget on
/// a task and the last attempt still produced an absence.
///
/// 🚨 **It says how often the crew tried, and that it does not try again by
/// itself** (ADR-0010, F373: the second attempt buys 6.4–21.1 points and the
/// third buys 0.7–6.7, so the third is a per-population decision rather than a
/// default). An operator who is not told a budget ran out reads this as the
/// system giving up arbitrarily, which is the reading F393 says v1 earns.
///
/// ⚠ It does not repeat the failure — `why` is a sentence about something that
/// did not happen, and the attempts it names carry theirs on the log.
#[must_use]
pub fn exhausted(spent: u32, why: &Why) -> String {
    let times = if spent == 1 {
        "once".to_owned()
    } else {
        format!("{spent} times")
    };
    format!(
        "The crew tried {times} and has nothing that can be tested: {why}.\n\n\
         It does not try again by itself. Tell it what to do differently, take it over \
         yourself, or end the task."
    )
}
