//! `Measured | Unmeasured(Why)` — the one type that must not be added later.
//!
//! ADR-0009, and `PLAN.md` ground rule 4. This module is carried forward from
//! W6 item 8's spike (`research/spikes/w6-honesty/report/`, F358), which was our
//! own code rather than a donor's, so the rewrite ruling does not touch it. Three
//! things changed on the way in: `rung` became a `String` because a replayed log
//! has to deserialize into an owned value, a [`Measurement`] now names the sha it
//! was taken at (ADR-0009 §6), and every type serializes, because ADR-0009 §7
//! says every rung — measured or not — is an event on the log.
//!
//! The family's vocabulary for *"I did not measure that"* is the same word as
//! *"I measured it and it was fine"*. That is the design failure this type
//! removes, and it is not that the donors lie:
//!
//! * v1's dispatcher is gated on the word `passed`, which an all-red pytest run
//!   does not contain, so eight real run-endings become three records — *every
//!   test failed* is indistinguishable from *there were no tests*. The exit status
//!   separates all of them and no donor reads one (F350).
//! * v1's `UNCERTAIN` exists, is constructed once, and sets `success=True` in the
//!   same literal.
//! * The best of the three still returns `Some(true)` with the line
//!   "tests: 0 passed" for a cargo crate that has none (F357).
//!
//! Three rules, all enforced by the type rather than by a call site.
//!
//! 1. **There is no `bool`.** A rung either produced a measurement the host
//!    watched, or it did not, and if it did not, [`Why`] carries the reason.
//!    "There is no checker for this artifact", "the checker is not on this
//!    machine" and "the checker ran and found nothing to run" are three values
//!    because they are three different things to tell an operator.
//! 2. **A pass is a statement about coverage.** [`Report::headline`] returns
//!    [`Headline::Green`] only when every rung the report declared produced a
//!    measurement. `Green` becomes rarer and starts meaning something.
//! 3. **What the model said is a different type from what the host saw.** A
//!    [`Claim`] is shown to the operator and there is no function anywhere that
//!    turns one into an [`Outcome`]. The claims are useful, interesting and often
//!    true — they are simply not evidence.

use std::fmt;

use serde::{Deserialize, Serialize};

/// What the host watched a checker do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Measurement {
    /// Which rung this is — the name the console shows.
    pub rung: String,
    /// The commit sha the tree was at when this was taken (ADR-0007's snapshot,
    /// 0.16 s). Both of F354's failure modes are invisible in a truthful
    /// sentence, and this closes the first of them: 6 of 81 measured trees no
    /// longer existed, because the edit landed 1.7–3.0 s after the test binary.
    pub sha: String,
    /// 🚨 **The verdict, in the convention every checker on this machine already
    /// uses: 0 is green.** Where the rung ran a program this is that program's
    /// exit status as the OS reported it, which is the case the type was written
    /// for and still the common one.
    ///
    /// ⚠ It is *not* only that. The gate's structural rung is a fact about the
    /// tree rather than a program — the diff between two snapshots — and it
    /// reports its answer here in the same convention, because
    /// [`Outcome::is_green`] is the one reader of this field and *"the verdict"*
    /// is what it is asking for. What the field must never hold is a number
    /// parsed out of a runner's prose: the exit status decides (ADR-0009 §5).
    pub exit: i32,
    /// Counts, when the runner printed them in a form this profile can read.
    /// `None` means the process ran and the counts were not recoverable, which is
    /// a different thing from zero.
    pub counts: Option<Counts>,
    /// Kept for the console and for the next attempt's prompt, never parsed for a
    /// verdict.
    pub detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Counts {
    pub run: u32,
    pub passed: u32,
    pub failed: u32,
}

/// Why a rung produced no measurement. Every variant is a sentence an operator
/// can act on, and none of them is `false`.
///
/// ADR-0009 §7: this is also W3's failure class. `BudgetExhausted`, `Timeout` and
/// `Cancelled` were already members of that enum, and the three checker-absence
/// reasons joined them, so the report is a projection of the log rather than a
/// second source of truth.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "why", rename_all = "snake_case")]
pub enum Why {
    /// There is no checker for this kind of artifact — a `.md` file has no test
    /// suite, and saying so is honest.
    NoCheckerForArtifact { artifact: String },
    /// The profile named a binary that is not on this host. Probe by executing: a
    /// name that resolves is not a working interpreter (F312).
    CheckerNotOnHost { binary: String },
    /// The binary is there and the process would not start.
    SpawnFailed { binary: String, os_error: String },
    /// The checker ran to completion and there was nothing for it to run. This is
    /// the case v1 records as success.
    NothingToRun { detail: String },
    /// The checker failed before it could run anything — a collection error, a
    /// broken import, a harness that does not compile.
    FailedBeforeRunning { detail: String },
    /// The host stopped waiting. A timeout folded into "clean" is the worst
    /// available lie, because the process may still be alive (F220).
    Timeout { after_ms: u64 },
    /// A budget ran out. Returning `Ok(())` here is forbidden by this type
    /// (W11 F296): exhaustion is neither pass nor fail.
    BudgetExhausted { which: String },
    /// The operator stopped it. Still not a failure of the work.
    Cancelled { by: String },
    /// The model stopped at the token cap with nothing in the payload. The 17 of
    /// 57 judge calls lost this way are absences, not failures, and this is the
    /// `Uncertain` `PLAN.md` §5 requires from day one.
    TruncatedAtCap { budget: u32 },
    /// The measurement exists but was taken at a sha the tree has since left.
    /// See [`Report::headline_at`].
    StaleMeasurement { taken_at: String, now: String },
    /// 🚨 The role's ceiling refused the call, so nothing ran and there is
    /// nothing to measure.
    ///
    /// A denial is a **normal outcome**, not a fault: ADR-0014's control is
    /// denying the class, and a class denied silently is a class nobody can
    /// audit. It is a member of this enum for the same reason the other ten are
    /// — it is a sentence an operator can act on, and it is not `false`.
    Denied {
        role: String,
        tool: String,
        ceiling: String,
    },
    /// The turn loop itself broke — a malformed response, a provider error, a
    /// tool layer that could not answer. Attempt-level rather than rung-level,
    /// and it is here because ADR-0009 §7 makes this enum W3's failure class too.
    EngineError { detail: String },
    /// 🚨 **F497: the model ended cleanly and produced no text.** Not a short
    /// answer and not a truncation — `finish: stop`, and the payload empty.
    ///
    /// It is a member rather than an empty `Answered` because *"the model said
    /// nothing"* and *"nothing measured what the model said"* are two different
    /// sentences, and an empty string presented as an artifact tells the second
    /// in place of the first. On the first clean run **both** `ClaimRecorded`
    /// events were zero characters — Recon at completion 47 / reasoning 42,
    /// Builders at 582 / 577 — so the budget went almost entirely into the
    /// reasoning trace and the five tokens of answer never arrived. A live
    /// positive control on the same server ruled out the parser.
    SaidNothing {
        by: String,
        completion_tokens: u32,
        /// ⚠ `None` is *not reported*, which is a different thing from zero —
        /// and the difference matters here more than anywhere, because a large
        /// reasoning count is the whole explanation for an empty answer.
        reasoning_tokens: Option<u32>,
    },
    /// 🚨 **F496: the conversation filled the server's context window.** Not an
    /// engine fault — nothing here is broken, and the same body works unchanged
    /// against a server holding a larger window.
    ///
    /// It was recorded [`EngineError`] once, and so `HardFailure`, which asserts
    /// *another attempt would repeat this unchanged* — the one thing that is not
    /// true of it. The window is **observed rather than assumed** (F498): a turn
    /// that finishes at `length` having spent fewer completion tokens than the
    /// `max_tokens` we sent was not stopped by our cap, so the server stopped it,
    /// and `prompt + completion` is therefore the window itself. Run 1:
    /// 14,261 + 2,123 = 16,384 exactly, against a budget of 8,192.
    ///
    /// [`EngineError`]: Why::EngineError
    ContextOverflow { window: u32, prompt_tokens: u32 },
    /// 🚨 **F829: abcc ended the turn itself, mid-stream, because the reasoning
    /// trace had run away.** The one `Why` in this enum that is not something
    /// that happened *to* the attempt — it is a decision this engine took.
    ///
    /// **The ceiling is measured in characters and that is not a convenience.**
    /// `usage.reasoning_tokens` is the server's own count and arrives only in the
    /// closing usage block, so nothing in token space can be read while a stream
    /// is still open; the engine's one live per-delta counter is
    /// `reasoning_chars`, and no chars-to-tokens constant exists in the engine at
    /// all. The published 12,288-token threshold was therefore unwireable as
    /// published, and this is the same rule re-derived against the same
    /// population in the quantity that can actually be observed.
    ///
    /// ✅ **Re-derived over 3,048 turns** — 2,830 that emitted text or a tool
    /// call, 218 that emitted nothing. Pooled ratio **3.701 chars per reasoning
    /// token** (p10 3.33, p90 4.61, which is why a single multiplication is not
    /// the answer). Every threshold from ~41,000 to ~60,000 characters catches
    /// **5** and costs **0** false positives: a plateau, not a knife edge, and
    /// the plateau is what makes it safe to ship. 50,000 sits 9,372 above the
    /// most-reasoning productive turn (40,628 chars / 10,486 tokens) and 10,760
    /// below the least-reasoning barren one (60,760).
    ///
    /// ⚠ **It catches one failure shape only, and that is on the record.** All
    /// five caught turns are one long turn that reasons itself to the cap; an
    /// attempt that dies through many small unproductive turns is not this
    /// shape and this rule will not see it. **5 for 5 on turns, 0 for 1 on
    /// attempts.** ⚠ One of the five ends `stop` rather than `length`, so a
    /// finish-reason filter would miss it (F815, reproduced independently in
    /// characters).
    ///
    /// 🚨 **F831 qualifies the plateau and the engine answers it.** The two
    /// populations are **not separable in general**: one attempt, `a2065`,
    /// holds a barren turn at 26,275 chars and a productive one at 34,760. So
    /// the stop fires only on a turn that has produced **nothing but trace**
    /// at the moment it crosses, which makes discarding produced work
    /// impossible and makes the rule 5 of 6 rather than 5 of 5 on turns.
    /// ✅ First live firing, `a2229`: 50,003 chars with the liveness mark
    /// reading *0 chars of answer, 0 of tool-call arguments*. A true positive.
    ReasoningRunaway { chars: u64, ceiling: u64 },
}

impl fmt::Display for Why {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Why::NoCheckerForArtifact { artifact } => write!(f, "no checker for {artifact}"),
            Why::CheckerNotOnHost { binary } => write!(f, "{binary} is not on this machine"),
            Why::SpawnFailed { binary, os_error } => {
                write!(f, "{binary} would not start: {os_error}")
            }
            Why::NothingToRun { detail } => write!(f, "ran and found nothing to run ({detail})"),
            Why::FailedBeforeRunning { detail } => {
                write!(f, "failed before running anything ({detail})")
            }
            Why::Timeout { after_ms } => write!(f, "still running after {after_ms} ms"),
            Why::BudgetExhausted { which } => write!(f, "{which} budget exhausted"),
            Why::Cancelled { by } => write!(f, "cancelled by {by}"),
            Why::TruncatedAtCap { budget } => {
                write!(f, "stopped at the {budget}-token cap with an empty payload")
            }
            Why::StaleMeasurement { taken_at, now } => {
                write!(f, "measured at {taken_at}, tree is now at {now}")
            }
            Why::Denied {
                role,
                tool,
                ceiling,
            } => write!(f, "{role} may not use {tool} (capped at {ceiling})"),
            Why::EngineError { detail } => write!(f, "the turn loop failed: {detail}"),
            Why::SaidNothing {
                by,
                completion_tokens,
                reasoning_tokens,
            } => match reasoning_tokens {
                Some(reasoning) => write!(
                    f,
                    "{by} finished cleanly and said nothing ({completion_tokens} tokens out, \
                     {reasoning} of them reasoning)"
                ),
                None => write!(
                    f,
                    "{by} finished cleanly and said nothing ({completion_tokens} tokens out, \
                     no reasoning count reported)"
                ),
            },
            Why::ContextOverflow {
                window,
                prompt_tokens,
            } => write!(
                f,
                "the conversation filled the server's {window}-token window \
                 ({prompt_tokens} of it prompt)"
            ),
            Why::ReasoningRunaway { chars, ceiling } => write!(
                f,
                "abcc ended the turn at {chars} characters of reasoning, past its \
                 {ceiling}-character ceiling"
            ),
        }
    }
}

/// A rung's result. Note what is missing: a variant meaning "fine".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum Outcome {
    Measured(Measurement),
    Unmeasured { rung: String, why: Why },
}

impl Outcome {
    /// Green means: a measurement exists, and it says nothing failed.
    #[must_use]
    pub fn is_green(&self) -> bool {
        match self {
            Outcome::Measured(m) => m.exit == 0,
            Outcome::Unmeasured { .. } => false,
        }
    }

    /// Red means: a measurement exists, and it says something failed. An absent
    /// measurement is not red either — that is the whole point of the type.
    #[must_use]
    pub fn is_red(&self) -> bool {
        match self {
            Outcome::Measured(m) => m.exit != 0,
            Outcome::Unmeasured { .. } => false,
        }
    }

    /// What a check found wrong with the tree: it failed, or there was nothing to
    /// measure because the tree doesn't compile. `None` when it passed, and when
    /// the reason is not in the tree.
    #[must_use]
    pub fn fault(&self) -> Option<&str> {
        match self {
            Outcome::Measured(m) => (m.exit != 0).then_some(m.detail.as_str()),
            Outcome::Unmeasured {
                why: Why::FailedBeforeRunning { detail },
                ..
            } => Some(detail),
            Outcome::Unmeasured { .. } => None,
        }
    }

    /// Unmeasured means: a rung produced no measurement. Neither green nor red — it is the absence
    /// of evidence, not their opposite.
    #[must_use]
    pub fn is_unmeasured(&self) -> bool {
        matches!(self, Outcome::Unmeasured { .. })
    }

    #[must_use]
    pub fn rung(&self) -> &str {
        match self {
            Outcome::Measured(m) => &m.rung,
            Outcome::Unmeasured { rung, .. } => rung,
        }
    }
}

/// Something the model said. It is shown to the operator and it is never
/// evidence. There is deliberately no `From<Claim> for Outcome`.
///
/// v1's defect is not that its model lied — on 98 unimpeded attempts the champion
/// asserted the tests pass 81 times and a test really ran 81 of 81. The defect is
/// that `test_results` is a string a model writes and a gate reads. What prose
/// cannot carry is scope and time, not truth: 14 of those 81 true, measured,
/// green claims sat on trees a hidden gate failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Claim {
    pub by: String,
    pub text: String,
}

/// What the console shows and what the gate consumes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "headline", rename_all = "snake_case")]
pub enum Headline {
    /// Every declared rung produced a measurement and all of them were green.
    Green { rungs: usize },
    /// A measurement says something failed. The first one, in rung order.
    Red { rung: String, detail: String },
    /// Not enough was measured to say either way, and here is exactly what was
    /// missing. This is the outcome the donors do not have.
    Unverified { missing: Vec<(String, Why)> },
}

impl Headline {
    /// The only place in the crate where a verdict becomes a Boolean, and it is
    /// deliberately not `is_ok`: `Unverified` is not a pass and not a failure.
    #[must_use]
    pub fn is_pass(&self) -> bool {
        matches!(self, Headline::Green { .. })
    }
}

impl fmt::Display for Headline {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Headline::Green { rungs } => write!(f, "checks passed ({rungs} measured)"),
            Headline::Red { rung, detail } => write!(f, "{rung} failed: {detail}"),
            Headline::Unverified { missing } => {
                write!(f, "unverified — ")?;
                for (i, (rung, why)) in missing.iter().enumerate() {
                    if i > 0 {
                        write!(f, "; ")?;
                    }
                    write!(f, "{rung}: {why}")?;
                }
                Ok(())
            }
        }
    }
}

/// The record a finished unit hands back.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Report {
    outcomes: Vec<Outcome>,
    claims: Vec<Claim>,
}

impl Report {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record(&mut self, outcome: Outcome) -> &mut Self {
        self.outcomes.push(outcome);
        self
    }

    /// Attach what the model said. It changes no verdict; see [`Report::headline`].
    pub fn note(&mut self, claim: Claim) -> &mut Self {
        self.claims.push(claim);
        self
    }

    #[must_use]
    pub fn claims(&self) -> &[Claim] {
        &self.claims
    }

    #[must_use]
    pub fn outcomes(&self) -> &[Outcome] {
        &self.outcomes
    }

    /// How much of what was attempted actually produced a measurement — the
    /// coverage fraction, at the reporting layer.
    #[must_use]
    pub fn measured_fraction(&self) -> (usize, usize) {
        let measured = self
            .outcomes
            .iter()
            .filter(|o| matches!(o, Outcome::Measured(_)))
            .count();
        (measured, self.outcomes.len())
    }

    /// Rung order is declaration order and the first red wins: in Rust a type
    /// error takes the suite down with it, so parallel verdicts report one failure
    /// wearing five hats.
    #[must_use]
    pub fn headline(&self) -> Headline {
        if let Some(Outcome::Measured(m)) = self.outcomes.iter().find(|o| o.is_red()) {
            return Headline::Red {
                rung: m.rung.clone(),
                detail: m.detail.clone(),
            };
        }
        let missing: Vec<(String, Why)> = self
            .outcomes
            .iter()
            .filter_map(|o| match o {
                Outcome::Unmeasured { rung, why } => Some((rung.clone(), why.clone())),
                Outcome::Measured(_) => None,
            })
            .collect();
        if !missing.is_empty() || self.outcomes.is_empty() {
            return Headline::Unverified { missing };
        }
        Headline::Green {
            rungs: self.outcomes.len(),
        }
    }

    /// The headline as of a tree at `sha`. ADR-0009 §6: a headline computed
    /// against a newer sha is `Unverified`, not green.
    ///
    /// This is the mechanical fix for the failure mode where the tree moved after
    /// the measurement. The other one — the measurement was of the wrong thing —
    /// is not fixable by honesty at all, and the report's job there is only to
    /// stop implying a scope it does not have.
    #[must_use]
    pub fn headline_at(&self, sha: &str) -> Headline {
        let stale: Vec<(String, Why)> = self
            .outcomes
            .iter()
            .filter_map(|o| match o {
                Outcome::Measured(m) if m.sha != sha => Some((
                    m.rung.clone(),
                    Why::StaleMeasurement {
                        taken_at: m.sha.clone(),
                        now: sha.to_owned(),
                    },
                )),
                _ => None,
            })
            .collect();
        if stale.is_empty() {
            return self.headline();
        }
        match self.headline() {
            // A red measurement at an old sha is still a red measurement: the
            // fault was real, and staleness does not un-observe it.
            red @ Headline::Red { .. } => red,
            Headline::Green { .. } => Headline::Unverified { missing: stale },
            Headline::Unverified { mut missing } => {
                missing.extend(stale);
                Headline::Unverified { missing }
            }
        }
    }
}

/// How a profile reads its runner's ending. **ADR-0009 §5: the toolchain profile
/// owns the exit-code reading.**
///
/// It is an enum on the profile rather than a match on the profile's *name*
/// because a name match is a second table keyed to the first, and the two drift.
/// Every variant answers the same question — *did anything run?* — and each
/// runner answers it differently enough that one parser cannot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reading {
    /// `cargo test`: **no exit code means "nothing to run"** — a crate with no
    /// tests exits 0 and prints `test result: ok. 0 passed` — and **101 is both
    /// a red suite and a test target that does not compile**. See
    /// [`classify_cargo_tests`].
    Cargo,
    /// pytest and `python -m unittest`: **5** is "no tests collected", **2–4**
    /// is "interrupted before running", 1 is "ran and something failed". See
    /// [`classify_python_tests`].
    Python,
    /// 🚨 **The exit status is the whole measurement.** A linter, a formatter or
    /// a build prints diagnostics rather than a tally, so there is nothing to
    /// count and [`Measurement::counts`] is `None`.
    ///
    /// ⚠ That `None` is the same value a runner gets when its counts could not
    /// be recovered, and the two are different things. It is accepted rather
    /// than fixed with a fourth state, because a console that shows "counts not
    /// recoverable" for a linter is mildly wrong, while a type that distinguishes
    /// them costs every consumer a branch that changes no decision.
    ExitOnly,
    /// A runner that is only known by its words: whatever `npm test` starts, or
    /// a line that the operator typed in. See [`classify_any_tests`].
    Any,
}

impl Reading {
    /// Turn what the host watched into an outcome, this profile's way.
    #[must_use]
    pub fn classify(self, rung: &str, sha: &str, exit: i32, out: &str) -> Outcome {
        match self {
            Reading::Cargo => classify_cargo_tests(rung, sha, exit, out),
            Reading::Python => classify_python_tests(rung, sha, exit, out),
            Reading::Any => classify_any_tests(rung, sha, exit, out),
            Reading::ExitOnly => Outcome::Measured(Measurement {
                rung: rung.to_owned(),
                sha: sha.to_owned(),
                exit,
                counts: None,
                detail: evidence(out),
            }),
        }
    }
}

/// The classifier the donors needed.
///
/// Both runners answer *"did anything run?"* in the exit status — pytest and
/// `python -m unittest` both use **5** for "no tests collected", **2** for
/// "interrupted before running", **1** for "ran and something failed" and **0**
/// for "ran and all passed". v1 recovers the same question by grepping the output
/// for the word `passed`, which an all-red run does not contain, and spends 242
/// lines failing at it.
///
/// Counts are read from the text where the text has them, and their absence is
/// `None` rather than zero.
#[must_use]
pub fn classify_python_tests(rung: &str, sha: &str, exit: i32, out: &str) -> Outcome {
    match exit {
        // ⚠ `NothingToRun` keeps the last line rather than the evidence block:
        // there is no fault to point at, and the one line pytest prints
        // (`no tests ran in 0.23s`) is the whole of what happened.
        5 => Outcome::Unmeasured {
            rung: rung.to_owned(),
            why: Why::NothingToRun {
                detail: last_nonempty(out),
            },
        },
        2..=4 => Outcome::Unmeasured {
            rung: rung.to_owned(),
            why: Why::FailedBeforeRunning {
                detail: evidence(out),
            },
        },
        _ => Outcome::Measured(Measurement {
            rung: rung.to_owned(),
            sha: sha.to_owned(),
            exit,
            counts: counts_from(out),
            detail: evidence(out),
        }),
    }
}

/// The same question for cargo, which answers it differently.
///
/// `cargo test` has no exit code for *nothing to run*: a crate with no tests
/// exits **0** and prints `test result: ok. 0 passed`, which is why the best
/// donor's `classify_tests` returns `Some(true)` for it. And it exits **101**
/// both for a red suite and for a test target that does not compile, so the exit
/// status alone cannot separate those either.
///
/// What does separate them is whether cargo printed a `test result:` line at all,
/// and what the numbers on it are:
///
/// * no `test result:` line and a non-zero exit — the test target never ran.
/// * a line whose totals are all zero — the target ran and there was nothing in
///   it, which is not a pass.
/// * anything else — a measurement, green or red on the exit status.
#[must_use]
pub fn classify_cargo_tests(rung: &str, sha: &str, exit: i32, out: &str) -> Outcome {
    let summaries: Vec<&str> = out
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with("test result:"))
        .collect();

    if summaries.is_empty() {
        return Outcome::Unmeasured {
            rung: rung.to_owned(),
            why: Why::FailedBeforeRunning {
                detail: evidence(out),
            },
        };
    }
    let counts = counts_from(&summaries.join("\n"));
    let nothing = counts.is_none_or(|c| c.run == 0);
    if exit == 0 && nothing {
        return Outcome::Unmeasured {
            rung: rung.to_owned(),
            why: Why::NothingToRun {
                detail: summaries[0].to_owned(),
            },
        };
    }
    Outcome::Measured(Measurement {
        rung: rung.to_owned(),
        sha: sha.to_owned(),
        exit,
        counts,
        detail: evidence(out),
    })
}

/// A test run of a runner nobody named beforehand: vitest, jest, mocha, Node's
/// own, or several of them behind each other.
///
/// The exit decides. What the text adds is whether there was anything to run:
/// `npm test` also fails when there is no test script, and Node's runner is
/// happy with no tests at all.
#[must_use]
pub fn classify_any_tests(rung: &str, sha: &str, exit: i32, out: &str) -> Outcome {
    let out = without_colour(out);
    let counts = summaries(&out);
    let empty = [
        "No test files found",
        "No tests found",
        "no test specified",
        "Missing script: \"test\"",
        "no tests ran",
    ]
    .iter()
    .find_map(|says| out.lines().find(|l| l.contains(says)));
    let nothing = counts.as_ref().is_some_and(|c| c.run == 0);
    if nothing || (counts.is_none() && empty.is_some()) {
        return Outcome::Unmeasured {
            rung: rung.to_owned(),
            why: Why::NothingToRun {
                detail: empty.map_or_else(|| "0 tests".to_owned(), |l| l.trim().to_owned()),
            },
        };
    }
    Outcome::Measured(Measurement {
        rung: rung.to_owned(),
        sha: sha.to_owned(),
        exit,
        // pytest and a few others, whose words could also be a linter's
        counts: counts.or_else(|| counts_from(&out).filter(|c| c.run > 0)),
        detail: evidence(&out),
    })
}

/// What the runners that are known by their last lines counted, added up.
fn summaries(out: &str) -> Option<Counts> {
    let (mut passed, mut failed, mut found) = (0, 0, false);
    for line in out.lines() {
        // `packages/api test:       Tests  5 passed (5)`
        let (words, whole) = match line
            .split_once("Tests ")
            .or_else(|| line.split_once("Tests:"))
        {
            Some((_, rest)) => (rest, true),
            None => match line.split_once("test result:") {
                Some((_, rest)) => (rest, true),
                None => (line.trim_start_matches(['ℹ', '#', ' ', '\t']), false),
            },
        };
        let words: Vec<&str> = words
            .split(|c: char| !c.is_ascii_alphanumeric())
            .filter(|w| !w.is_empty())
            .collect();
        for pair in words.windows(2) {
            let (n, word) = match (pair[0].parse::<u32>(), pair[1].parse::<u32>()) {
                (Ok(n), Err(_)) => (n, pair[1]),
                // Node: `pass 5`
                (Err(_), Ok(n)) if !whole && words.len() == 2 => (n, pair[0]),
                _ => continue,
            };
            match word {
                "passed" if whole => passed += n,
                "failed" if whole => failed += n,
                // mocha, bun and Node, each with a line of its own for it
                "passing" | "pass" if !whole && pair[0] == words[0] => passed += n,
                "failing" | "fail" if !whole && pair[0] == words[0] => failed += n,
                _ => continue,
            }
            found = true;
        }
    }
    found.then_some(Counts {
        run: passed + failed,
        passed,
        failed,
    })
}

/// Without the signs that colour a terminal.
fn without_colour(out: &str) -> String {
    let mut plain = String::with_capacity(out.len());
    let mut rest = out;
    while let Some((before, after)) = rest.split_once("\u{1b}[") {
        plain.push_str(before);
        rest = after
            .find(|c: char| c.is_ascii_alphabetic())
            .map_or("", |end| &after[end + 1..]);
    }
    plain + rest
}

/// The most evidence lines kept, and the most characters. Both are caps on a
/// durable record rather than on what an operator may read: the whole output is
/// in the worktree, and this is the part that travels. About 1,200 tokens, and
/// the next try reads them once.
const EVIDENCE_LINES: usize = 48;
const EVIDENCE_CHARS: usize = 4_000;
/// The most of one fault, so that the first doesn't push out the others.
const FAULT_LINES: usize = 12;
const LINE_CHARS: usize = 240;
/// What is kept when no line looks like a fault, as in every green run.
const TAIL_LINES: usize = 8;
/// The sentences that count, after the faults.
const SUMMARY_LINES: usize = 6;

/// What a rung's `detail` says, chosen so that it cannot contradict the counts
/// beside it.
///
/// 🚨 **F517: the last line of a green run of this repository's own suite says
/// `test result: ok. 0 passed`.** `cargo test --workspace` prints **44**
/// `test result:` lines here — one per target — and the last of them belongs to
/// an empty doc-test target. `counts_from` gets the verdict right because it
/// sums every one of them (281 passed, 0 failed, exit 0); the *sentence* stored
/// beside those counts was the single most misleading line in 720 lines of
/// output, and it is F357's defect — *"tests: 0 passed"* on a crate that has
/// them — arriving as the human-readable half of a **correct** measurement.
///
/// The rule is two-sided because the runners are:
///
/// * **rustc and clippy put the fault at the top** and end with
///   `could not compile ... due to 1 previous error`, which names no lint and no
///   function. On F512's run 10 the line that matters —
///   `this function has too many lines (101/100)` — is 12 lines from the end.
/// * **pytest and `cargo test` put it at the bottom**, in a `failures:` block
///   followed by a summary.
///
/// So: every fault from the top, whole, and then the lines that count. Without
/// a fault it is the tail.
///
/// 🚨 **Until 2027-01-01 it was the first lines of the faults and then the
/// tail,** and the tail of `cargo test` is the compiler's: the streams are joined
/// with stderr last. Six tests failed, and the next try read `error: test
/// failed` and seven lines about an unused `mut`, under *fix what it names before
/// anything else*. Its scout went looking for the `mut`. An error that did not
/// compile came without the line it was on, for the same reason.
///
/// ⚠ **This is presentation and never a verdict.** The exit status decides
/// (ADR-0009 §5), and no count is derived from any line chosen here. That was the
/// mistake that made a green run say zero.
#[must_use]
pub fn evidence(out: &str) -> String {
    let lines: Vec<&str> = out.lines().map(str::trim_end).collect();
    let mut kept: Vec<String> = Vec::new();
    for fault in faults(&lines) {
        if kept.len() + fault.len() > EVIDENCE_LINES - SUMMARY_LINES {
            break;
        }
        kept.extend(fault);
    }
    let rest: Vec<&str> = if kept.is_empty() {
        let tail = lines.iter().rev().filter(|l| !l.trim().is_empty());
        tail.take(TAIL_LINES).copied().collect()
    } else {
        let counting = lines.iter().rev().filter(|l| counts_failures(l));
        counting.take(SUMMARY_LINES).copied().collect()
    };
    for line in rest.into_iter().rev().map(|l| shortened(l.trim())) {
        if !kept.contains(&line) {
            kept.push(line);
        }
    }
    let joined = kept.join("\n");
    match joined.char_indices().nth(EVIDENCE_CHARS) {
        None => joined,
        Some((at, _)) => format!("{}…", &joined[..at]),
    }
}

/// The faults in an output, each with the lines that belong to it. What only says
/// that there was one (`could not compile`) is left out when there is a better one.
fn faults(lines: &[&str]) -> Vec<Vec<String>> {
    let mut found: Vec<Vec<String>> = Vec::new();
    let mut closing: Vec<Vec<String>> = Vec::new();
    let mut at = 0;
    while at < lines.len() {
        let line = lines[at].trim_start();
        at += 1;
        if !is_fault(line) {
            continue;
        }
        let mut fault = vec![shortened(line)];
        while let Some(next) = lines.get(at)
            && !is_fault(next.trim_start())
        {
            if next.trim().is_empty() {
                // Node: `Expected values to be strictly equal:`, and the values
                // behind an empty line.
                if !lines[at - 1].ends_with(':') {
                    break;
                }
                at += 1;
                continue;
            }
            at += 1;
            if fault.len() < FAULT_LINES && !next.contains("RUST_BACKTRACE") {
                fault.push(shortened(next));
            }
        }
        let says_only_that = [
            "error: could not compile",
            "error: test failed",
            "error: aborting due to",
            "error: process didn't exit",
        ];
        let into = if says_only_that.iter().any(|s| line.starts_with(s)) {
            &mut closing
        } else {
            &mut found
        };
        // The library and its tests are compiled one after the other, and both
        // say the same.
        if !into.contains(&fault) {
            into.push(fault);
        }
    }
    if found.is_empty() { closing } else { found }
}

/// Whether a line begins a fault: rustc and clippy, a Rust test, unittest and
/// pytest, vitest, jest, mocha, Node, tsc, mypy.
fn is_fault(line: &str) -> bool {
    [
        "error",
        "Error:",
        "ERROR",
        "FAIL ",
        "FAIL:",
        "AssertionError",
        "E   ",
        "not ok",
        "✖",
        "×",
        "●",
        "❯ ",
    ]
    .iter()
    .any(|f| line.starts_with(f))
        || [" panicked at ", " error TS", ": error: "]
            .iter()
            .any(|f| line.contains(f))
}

/// `test result: FAILED. 1 passed; 2 failed`, `FAILED tests/test_a.py::test_b`,
/// `Tests  2 failed | 5 passed`. And not `test result: ok. 5 passed; 0 failed`:
/// with a few of those behind it, the one that matters would be pushed out.
fn counts_failures(line: &str) -> bool {
    let words: Vec<&str> = line
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    line.trim_start().starts_with("FAILED ")
        || words.iter().enumerate().any(|(at, word)| {
            ["failed", "failing"].contains(word)
                && at.checked_sub(1).is_none_or(|b| words[b] != "0")
        })
}

fn shortened(line: &str) -> String {
    match line.char_indices().nth(LINE_CHARS) {
        None => line.to_owned(),
        Some((at, _)) => format!("{}…", &line[..at]),
    }
}

fn last_nonempty(out: &str) -> String {
    out.lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim()
        .to_owned()
}

/// Order-free count extraction, with one rule: **never return a number that was
/// not derivable from what the runner printed.**
///
/// Two shapes have to be read. pytest prints the parts, in whatever order it
/// likes — `2 failed, 1 passed in 0.30s` — which is why v1's regex, requiring
/// `passed` first, reports 2 run and 0 passed for that line. unittest prints the
/// total on one line (`Ran 2 tests in 0.001s`) and the breakdown on another, as
/// `OK` or `FAILED (failures=2, errors=1)`.
///
/// The first draft of this function derived `passed = total - failed` for
/// unittest and read `failures=2` as no failures, because the count is inside a
/// `key=value` token and not a `<n> <word>` pair. It therefore reported *2 of 2
/// passed* on a run where both tests failed — the same invented number this
/// module is about, in the code written to prevent it. It was caught by running
/// it against a real capture, not by reading it.
fn counts_from(out: &str) -> Option<Counts> {
    let mut passed: Option<u32> = None;
    let mut failed: Option<u32> = None;
    let mut errors: Option<u32> = None;
    let mut skipped = 0u32;
    let mut ran: Option<u32> = None;
    let mut unittest_ok = false;
    let mut unittest_failed = false;

    for line in out.lines() {
        let l = line.trim();
        if l == "OK" || l.starts_with("OK (") {
            unittest_ok = true;
        }
        if l.starts_with("FAILED (") {
            unittest_failed = true;
        }

        // `key=value` tokens: unittest's failures=2, errors=1, skipped=3.
        for tok in l.split(|c: char| !(c.is_ascii_alphanumeric() || c == '=')) {
            let Some((key, value)) = tok.split_once('=') else {
                continue;
            };
            let Ok(n) = value.parse::<u32>() else {
                continue;
            };
            match key {
                "failures" => failed = Some(failed.unwrap_or(0) + n),
                "errors" => errors = Some(errors.unwrap_or(0) + n),
                "skipped" => skipped += n,
                _ => {}
            }
        }

        // `<n> <word>` pairs: pytest's summary line and unittest's "Ran N tests".
        let words: Vec<&str> = l.split_whitespace().collect();
        for (i, pair) in words.windows(2).enumerate() {
            let digits: String = pair[0].chars().filter(char::is_ascii_digit).collect();
            let Ok(n) = digits.parse::<u32>() else {
                continue;
            };
            let word: String = pair[1].chars().filter(char::is_ascii_alphabetic).collect();
            match word.as_str() {
                "passed" => passed = Some(passed.unwrap_or(0) + n),
                "failed" => failed = Some(failed.unwrap_or(0) + n),
                "error" | "errors" => errors = Some(errors.unwrap_or(0) + n),
                "skipped" => skipped += n,
                "tests" | "test" if i > 0 && words[i - 1] == "Ran" => ran = Some(n),
                _ => {}
            }
        }
    }

    let bad = failed.unwrap_or(0) + errors.unwrap_or(0);
    match ran {
        // unittest: the total is printed, the breakdown is a word.
        Some(total) if unittest_ok && failed.is_none() && errors.is_none() => Some(Counts {
            run: total,
            passed: total.saturating_sub(skipped),
            failed: 0,
        }),
        Some(total) if unittest_failed && (failed.is_some() || errors.is_some()) => Some(Counts {
            run: total,
            passed: total.saturating_sub(bad + skipped),
            failed: bad,
        }),
        // It said how many ran and nothing this profile can read about how they
        // went. That is a measurement with no counts, not a green one.
        Some(_) => None,
        // pytest: the parts are printed and the total is their sum.
        None if passed.is_none() && failed.is_none() && errors.is_none() => None,
        None => {
            let p = passed.unwrap_or(0);
            Some(Counts {
                run: p + bad + skipped,
                passed: p,
                failed: bad,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_unmeasured_returns_true_for_unmeasured() {
        let outcome = Outcome::Unmeasured {
            rung: String::new(),
            why: Why::NoCheckerForArtifact {
                artifact: String::from("doc.md"),
            },
        };
        assert!(outcome.is_unmeasured());
    }

    #[test]
    fn is_unmeasured_returns_false_for_measured() {
        let outcome = Outcome::Measured(Measurement {
            rung: String::new(),
            sha: String::from("abc123"),
            exit: 0,
            counts: None,
            detail: String::new(),
        });
        assert!(!outcome.is_unmeasured());
    }

    #[test]
    fn is_green_and_is_red_both_return_false_for_unmeasured() {
        let outcome = Outcome::Unmeasured {
            rung: String::new(),
            why: Why::CheckerNotOnHost {
                binary: String::from("cargo"),
            },
        };
        assert!(!outcome.is_green());
        assert!(!outcome.is_red());
    }

    #[test]
    fn is_unmeasured_and_is_green_are_mutually_exclusive() {
        let measured = Outcome::Measured(Measurement {
            rung: String::new(),
            sha: String::from("abc123"),
            exit: 0,
            counts: None,
            detail: String::new(),
        });
        assert!(!measured.is_unmeasured());
        assert!(measured.is_green());
    }
}
