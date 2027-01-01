//! The argument surface, parsed by hand.
//!
//! No parser dependency. ADR-0006 counts this workspace's dependencies one at a
//! time and each one is argued for; a flag table this small does not earn one,
//! and the parse being a pure function over a `Vec<String>` is what lets every
//! shape below be a test rather than something discovered at a terminal.

use std::path::PathBuf;
use std::time::Duration;

use abcc_engine::{Sampling, Temperature, Tier};
use abcc_tui::Theme;

use crate::starter::Kind;

/// What to do, and the two things every subcommand shares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invocation {
    /// The operator's checkout. Defaults to the working directory.
    pub repo: Option<PathBuf>,
    /// Where the log and the worktrees live. Defaults per [`crate::home`].
    pub home: Option<PathBuf>,
    pub command: Command,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    /// Print the resolved paths and stop.
    Where,
    /// Put a task on the board.
    Task {
        prompt: String,
        title: Option<String>,
        /// How hard it looks, 1 to 10. For the map only.
        level: Option<u8>,
    },
    /// How the work is checked. With a line: this one from now on, and with an
    /// empty line what the repository says itself.
    Checks { line: Option<String> },
    /// A new project in a folder of its own.
    New { folder: PathBuf, kind: Kind },
    /// The board, from the projection.
    ///
    /// ⚠ Shows what is waiting on the operator. `--all` adds every
    /// finished task, which on a long-lived log is most of them.
    Board { all: bool },
    /// ADR-0012's after-action view: the log folded back into what happened.
    ///
    /// ⚠ With no task it prints every final state against the endings of the
    /// attempts underneath it, which is the question a board cannot answer — a
    /// state is the task's fact and an ending is the attempt's, and one word
    /// prints over five of them.
    ///
    /// 🚨 This is **not** `Cause::Replay`, which forks an attempt and re-runs
    /// work. This writes nothing.
    Replay { task: Option<TaskRef> },
    /// ADR-0012 §5's six queries, folded over the log.
    ///
    /// ⚠ Three of the six have no instrument and say so. They ask what the
    /// operator did at the console, and the console is a reader that does not
    /// depend on the store — so counting them is an ADR-level change and not a
    /// missing `match` arm.
    Fun,
    /// One attempt, end to end.
    Run(Box<Run>),
    /// One attempt as a conversation with the operator (PLAN-TOOL C1).
    Chat(Box<Chat>),
    /// Attempts until the board is quiet, on one slot.
    ///
    /// ⚠ It takes no `--task`, and that is the point rather than an omission:
    /// admission is a projection of the log (ADR-0004), so naming a task here
    /// would be a second answer to a question the board already answers.
    Fleet(Box<Run>),
    /// The reader, over the durable log.
    Watch { theme: Theme },
    /// The web screen, over the same log. Runs until it is stopped.
    Serve { port: u16, open: bool, run: Run },
    /// The model-confirmation check on its own.
    Check {
        model: Option<String>,
        base_url: Option<String>,
        fingerprint: Option<String>,
    },
    /// 🚨 The breaker's report: one real token out of the server, and F374's
    /// update rule over this log's own population.
    ///
    /// ⚠ It takes no `--fingerprint`. The fingerprint answers *which model*,
    /// and this asks *can this server produce a token at all* — a wedged server
    /// is serving the right model and answering nothing (F539).
    Breaker {
        model: Option<String>,
        base_url: Option<String>,
    },
    /// W13's ladder measurement.
    ///
    /// 🚨 Minutes go in and **seconds come out, here at the edge**. The ladder's
    /// unit is minutes and the record's unit is seconds, because a float in a
    /// quantity whose whole purpose is to be summed over months stops summing
    /// exactly — so the one conversion happens once, at the boundary, where it is
    /// a tested function rather than an arithmetic expression somewhere inland.
    Review {
        change: String,
        seconds: u32,
        by: Option<String>,
        crossed_boundary: bool,
    },
    /// 🚨 ADR-0014 §6: the weights are the one ungated input, and this is the
    /// verb that looks at them.
    ///
    /// A bare `abcc weights` is the same cheap check every run does, said out
    /// loud. `--verify` reads the whole file — **51.9 s on the champion** — and
    /// is the only thing that answers the question the threat-model row actually
    /// asks. `--repin` accepts what is there as the new reference, and is
    /// deliberately a separate word from `--verify`: re-pinning after a
    /// mismatch is a decision, never a repair.
    Weights {
        model: Option<String>,
        verify: bool,
        repin: bool,
    },
    /// The operator has read the work and takes responsibility for it.
    Accept { task: TaskRef, note: Option<String> },
    /// The operator has read the work and stops the task.
    Reject { task: TaskRef, note: Option<String> },
    /// 🚨 **W13's M1: the work leaves the worktree and becomes a commit.**
    ///
    /// The one act M1 leaves to the human, and until it existed there was none —
    /// `Accept` is `Aborted { CompletedByOperator }`, which says a person
    /// finished the work by hand and is deliberately not a merge. See
    /// [`crate::land`] for the entitlement, which is `Headline::Green` and is
    /// asked of the gate's own function rather than recomputed.
    Land { task: TaskRef },
    /// 🚨 **The reading [`crate::land`]'s own doc said was missing.**
    ///
    /// That module promises *here is the sha, here is the diff, here is the
    /// command that lands it*, and shipped two of the three: no verb in this
    /// binary ever printed a patch. So the operator was asked for
    /// `abcc review <change> <minutes>` on a change nothing would show them,
    /// and the measurement W13 scores this project on was a number typed over
    /// an unread diff. The checkpoints were always there — a pair of real
    /// commits held by a ref (F330) — and nothing read them.
    ///
    /// ⚠ **Read-only, and not an operator verb.** It moves no state and writes
    /// no row, so unlike its neighbours the fleet may call it.
    Diff { task: TaskRef },
    /// 🚨 ADR-0012 §4's eighth verb: the operator takes the keyboard **and a
    /// tree to use it in**.
    ///
    /// ⚠ It is narrower than [`abcc_core::task::Command::Commandeer`], which is
    /// legal from every non-terminal state. This one refuses while the fleet
    /// holds the slot, because the transition moves a state and the verb has to
    /// move a directory. See [`crate::takeover`].
    Take { task: TaskRef },
    /// The operator hands a task they took over back to the fleet, snapshotting
    /// whatever they did in it first.
    Release { task: TaskRef },
    /// 🚨 One frame of the battlefield, as a sixel, straight to stdout.
    ///
    /// ADR-0012's flagship, made visible before it is wired to the log. It is
    /// deliberately a **still** and deliberately not a screen: what it answers is
    /// *does this terminal draw our composite*, which is the question the whole
    /// Console milestone rests on and the one the W5 spike could only answer for
    /// the spike's own encoder.
    ///
    /// ⚠ It takes a sprite directory rather than knowing one. The corpus lives
    /// outside this repository and a path compiled in here would be a path that
    /// is wrong on every other machine.
    Paint(Paint),
}

/// Everything `paint` takes. Its own struct for the reason [`Run`] is: six
/// values that travel together, and a function that took them one by one would
/// be past the argument count clippy allows and past the one a reader can hold.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paint {
    pub sprites: Option<String>,
    /// Sprite height in pixels, defaulting to 120. 75-120 is the band David
    /// judged reads as C&C at arm's length (F143), and 120 is the top of it.
    pub px: u32,
    /// Field size in pixels.
    pub size: (u32, u32),
    /// Draw the art instead of the fleet.
    pub corpus: bool,
    /// 🚨 Play the field for this long instead of drawing one frame, and
    /// report what it achieved. The four pictures the corpus can draw are
    /// all animations (F642) and a still shows none of it.
    pub play: Option<Duration>,
    /// How tall a terminal cell is, in pixels. **Told rather than asked:**
    /// `crossterm::terminal::window_size` is `Unsupported` on Windows and
    /// the alternative is a DA-style probe, which this command refuses to
    /// do for the reason `paint.rs` gives — a probe that waits for an answer
    /// can hang, and the operator can already see whether a picture arrived.
    ///
    /// ⚠ **The operator can see a gap; they cannot see a clipped frame**
    /// (F730), so the default is short rather than accurate. Both the number
    /// and the argument for it live at `paint::CELL`, beside the arithmetic
    /// that spends them.
    pub cell: u32,
}

/// Everything `run` takes. Boxed in [`Command`] because it is much the largest
/// variant and clippy is right about that.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Run {
    /// The task to run. Defaults to the first `Queued` one on the board.
    pub task: Option<TaskRef>,
    pub model: Option<String>,
    pub base_url: Option<String>,
    pub fingerprint: Option<String>,
    pub unit: Option<u8>,
    pub rounds: Option<u32>,
    pub idle_gap: Option<Duration>,
    /// 🚨 **The slot's tool ceiling**, capping every head this run's attempts
    /// use. `None` is *the slot allows what the role asks for*, which is what
    /// every run did before the flag existed.
    ///
    /// It is a tier and never a list of tool names, because an argument check
    /// binds only the tool that has an argument (W7, four times) — the class is
    /// the thing that can be denied.
    pub ceiling: Option<Tier>,
    /// 🚨 **How many characters of reasoning one turn may spend, and `0`
    /// turns the stop off** (F831).
    ///
    /// It exists because a stop that cannot be disabled cannot be
    /// **measured**. `a2468` is the case: the ceiling ended the first Change
    /// phase the quality tier ever reached, correctly by every signal the
    /// loop had — and *whether that turn would have produced anything* is
    /// then unobservable, because the observation is the thing the stop
    /// prevents. An operator running the arm that validates the rule needs to
    /// be able to take the rule out of the path.
    pub reasoning_ceiling: Option<usize>,
    /// `--temperature`. `None` is the engine's default, which is `0`.
    pub temperature: Option<Temperature>,
    /// The page's other settings for the model. There are no flags for them: a
    /// run in a terminal is how two runs are compared, and answers as before.
    pub sampling: Sampling,
    /// `--evict`: stub stale tool results before the server's window fills
    /// (PLAN-TOOL B3). Off by default until the bench rules on it.
    pub evict: bool,
}

/// Everything `chat` takes: `run`'s flags, plus the ask that opens a new task.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Chat {
    /// A new task's prompt. `None` with no `--task` asks for it at the prompt.
    pub prompt: Option<String>,
    pub title: Option<String>,
    pub run: Run,
}

/// A task named on the command line, as `t42` or `42`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TaskRef(pub i64);

/// The parse did not produce an invocation.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum CliError {
    /// `--help`, or no arguments at all. Not a failure.
    #[error("{USAGE}")]
    Help,
    #[error("{0}\n\n{USAGE}")]
    Usage(String),
    /// `--version`. Not a failure.
    #[error("{0}")]
    Version(String),
}

pub const USAGE: &str = "\
abcc — the command center. One attempt at a time, over one repository.

  abcc where                          where this repository's log and worktrees are
  abcc new <folder> --kind <K>        a new project with its first commit and a test
                                      that passes; K is rust, python, js, ts or page
  abcc checks [<command>]             how the work here is checked; with a command, in
                                      quotes, that one from now on, and with --default
                                      again what the repository says itself
  abcc task <prompt> [--title T] [--level N]
                                      put a task on the board; the level, 1 to 10, is
                                      how large its fortress is on the web screen
  abcc board [--all]                  what is waiting on you; --all adds the finished
  abcc replay [t42]                   after-action: how a task got where it is
  abcc fun                            ADR-0012 §5's six queries, over the log
  abcc chat [<ask>] [--task t42] [options]
                                      work on it together: you talk, it edits, in a
                                      worktree; /diff, /done (check, then land), /quit
  abcc run [--task t42] [options]     run one attempt on a queued task
  abcc fleet [options]                attempts until the board is quiet, one slot
  abcc watch [--theme command|classic]  the reader, over the log alone
  abcc serve [--port N] [--no-open]   the web screen, for a browser on this computer
                                      (default port: 4620)
  abcc check [--model M]              ask the server which model it is holding
  abcc breaker [--model M]            one real token, and what the log says about retrying
  abcc review <change> <minutes> [--by W] [--boundary]
  abcc weights [--model M] [--verify] [--repin]
                                      which bytes are behind the model; --verify
                                      re-reads the whole file (~52 s)
  abcc diff <task>                    what the attempt wrote, as a patch — read this
                                      before `land`, and before `review` counts you
  abcc land <task>                    a green attempt becomes a commit on this branch,
                                      and prints the sha `abcc review` takes
  abcc accept <task> [--note N]       the work is good; you take responsibility
  abcc reject <task> [--note N]       stop the task
  abcc take <task>                    take the keyboard: a worktree of your own, and the
                                      fleet will not admit it while you hold it
  abcc release <task>                 hand it back queued, snapshotting your work first
  abcc paint [--sprites DIR]          the fleet on the battlefield, as a sixel

Everywhere:
  --version         the version of this binary
  --repo <path>     the checkout to work on (default: the working directory)
  --home <path>     where the log and worktrees live (default: outside the repo)

run, chat and fleet:
  --model <name>    the model to ask for (default: $ABCC_MODEL)
  --url <base>      the server (default: $ABCC_MODEL_BASE_URL)
  --fingerprint <s> a substring that must appear in the served model id
  --unit <n>        the slot to run in (default: 0) -- run only, and so is --task
  --rounds <n>      tool rounds before the phase gives up
  --idle-gap <s>    seconds of silence on the stream that count as a hang
  --ceiling <tier>  cap every role in the slot: no-tools | read | write | exec
  --reasoning-ceiling <n>
                    characters of reasoning one turn may spend before abcc
                    ends it; 0 turns the stop off, which is how the rule
                    itself gets measured
  --temperature <t> 0 (the default) to 2, or server, which sends none and leaves
                    it to the server
  --evict           stub stale tool results at 60% of the server's window,
                    rather than let the server cut the middle

paint:
  --sprites <dir>   the sprite corpus (default: $ABCC_SPRITES)
  --px <n>          sprite height in pixels (default: 120)
  --size <WxH>      the field, in pixels (default: 640x360)
  --corpus          draw the art itself, not the fleet -- every distinct image
                    fit to stand on a field. The diagnostic for when the picture
                    looks wrong, or when new art arrives.
  --play <seconds>  play the field for that long instead of drawing one frame,
                    then report the frame rate it achieved. All four pictures
                    the corpus can draw are animations; a still shows none of
                    it. The roster is read once -- this plays the ART, not the
                    log.
  --cell <px>       how tall one terminal cell is (default: 16), which is all
                    that decides how many rows the picture is given. Windows
                    reports no pixel size and this command does not probe for
                    one, so the default is deliberately short: too short leaves
                    a gap under the picture, too tall makes the terminal cut the
                    bottom off it without saying so. If you see a gap, say what
                    your rows really are.

  The field is one building per mission and one unit per live task, ranked back
  to front: base, reserve, the line (positioned by slot), and the tasks waiting
  on you. Finished tasks are off it. The legend under the picture names them,
  because the field cannot.

  Run it in a terminal with sixel. Windows Terminal has had it since 1.22;
  tmux and Zellij strip it, and it does not survive most SSH multiplexers.

Both run and fleet read control verbs from stdin, and they differ in one thing:

  run    pause | halt | kill | redirect <prompt> | resume
  fleet  pause <task> | halt <task> | kill <task> | redirect <task> <prompt>
         resume <task> | ground | slot

  A sortie moves between tasks, so at a fleet every verb names its task -- a bare
  verb would go to whatever is flying when you press enter, which may not be what
  you were looking at. `slot` says what is flying; `ground` admits nothing more
  and lets what is in flight land.

  Three of the five have a mechanism all the way down: pause, halt and kill.
  redirect stops the attempt and records the prompt but forks no attempt from it
  yet, and nothing acts on resume at all -- `abcc take`, `abcc accept` and
  `abcc reject` are the ways out of Holding. Both desks say so when you use them.

take and release are not desk verbs, and that is the point: a desk verb is
addressed to an attempt that is flying, and you may only take over a task when
nothing is. `abcc take t42` moves it to UNDER MANUAL CONTROL and cuts you a
worktree at its last checkpoint -- the work as the fleet left it, or a fresh
snapshot of your checkout if it never ran. `abcc release t42` snapshots what you
did, takes the tree down and puts the task back on the board. accept and reject
close your workspace too: no task goes terminal still holding one.
";

/// Parse an argument list, without the program name.
///
/// # Errors
///
/// [`CliError::Help`] for `--help` or an empty list, [`CliError::Usage`] for
/// anything that is not an invocation.
pub fn parse<I: IntoIterator<Item = String>>(args: I) -> Result<Invocation, CliError> {
    let mut args: Vec<String> = args.into_iter().collect();
    if args.iter().any(|a| a == "--help" || a == "-h") {
        return Err(CliError::Help);
    }
    if args.is_empty() {
        return Err(CliError::Help);
    }
    if args.iter().any(|a| a == "--version") {
        return Err(CliError::Version(crate::VERSION.to_owned()));
    }

    // The two global flags are pulled out first so they can appear anywhere,
    // which is what an operator expects of `--repo`.
    let repo = take_flag(&mut args, "--repo")?.map(PathBuf::from);
    let home = take_flag(&mut args, "--home")?.map(PathBuf::from);

    let verb = args.remove(0);
    let command = match verb.as_str() {
        "where" => Command::Where,
        "board" => board_args(&mut args)?,
        "replay" => Command::Replay {
            task: replay_task(&args)?,
        },
        "checks" => checks_args(&mut args)?,
        "new" => new_args(&mut args)?,
        "fun" => {
            no_positionals(&args, "fun")?;
            Command::Fun
        }
        "task" => {
            let title = take_flag(&mut args, "--title")?;
            let level = take_level(&mut args)?;
            let prompt = one_positional(&args, "task", "a prompt")?;
            Command::Task {
                prompt,
                title,
                level,
            }
        }
        "run" => Command::Run(Box::new(run_args(&mut args, true)?)),
        "chat" => Command::Chat(Box::new(chat_args(&mut args)?)),
        "fleet" => Command::Fleet(Box::new(run_args(&mut args, false)?)),
        "watch" => watch_args(&mut args)?,
        "serve" => serve_args(&mut args)?,
        "check" => {
            let model = take_flag(&mut args, "--model")?;
            let base_url = take_flag(&mut args, "--url")?;
            let fingerprint = take_flag(&mut args, "--fingerprint")?;
            no_positionals(&args, "check")?;
            Command::Check {
                model,
                base_url,
                fingerprint,
            }
        }
        "paint" => paint_args(&mut args)?,
        "breaker" => {
            let model = take_flag(&mut args, "--model")?;
            let base_url = take_flag(&mut args, "--url")?;
            no_positionals(&args, "breaker")?;
            Command::Breaker { model, base_url }
        }
        "review" => {
            let by = take_flag(&mut args, "--by")?;
            let crossed_boundary = take_switch(&mut args, "--boundary");
            if args.len() != 2 {
                return Err(CliError::Usage(
                    "review takes a change and the minutes spent reviewing it: \
                     `abcc review <sha or task> <minutes>`"
                        .to_owned(),
                ));
            }
            Command::Review {
                change: args[0].clone(),
                seconds: minutes_as_seconds(&args[1])?,
                by,
                crossed_boundary,
            }
        }
        "weights" => {
            let model = take_flag(&mut args, "--model")?;
            let verify = take_switch(&mut args, "--verify");
            let repin = take_switch(&mut args, "--repin");
            no_positionals(&args, "weights")?;
            Command::Weights {
                model,
                verify,
                repin,
            }
        }
        "accept" | "reject" | "take" | "release" | "land" | "diff" => one_task(&verb, &mut args)?,
        other => {
            return Err(CliError::Usage(format!("{other:?} is not a command")));
        }
    };

    Ok(Invocation {
        repo,
        home,
        command,
    })
}

/// The verbs whose whole argument is one task, and at most a note.
///
/// Their own function because they are one shape, and because `parse` is at
/// clippy's line ceiling; `paint_args` is here for the same reason. ⚠ It is a
/// *shape*, not a role: five of these are the operator acting on a task and
/// `diff` only looks at one, so nothing may be inferred here about who is
/// allowed to type them. [`Command::Diff`] says why that distinction matters.
///
/// ⚠ `take` and `release` deliberately have no `--note`. A note on `accept` or
/// `reject` is the record of *why a task ended*; a take-over is the beginning of
/// some work, and its record is the checkpoint at the other end.
fn one_task(verb: &str, args: &mut Vec<String>) -> Result<Command, CliError> {
    let note = match verb {
        "accept" | "reject" => take_flag(args, "--note")?,
        _ => None,
    };
    let task = task_ref(&one_positional(args, verb, "a task")?)?;
    Ok(match verb {
        "accept" => Command::Accept { task, note },
        "reject" => Command::Reject { task, note },
        "land" => Command::Land { task },
        "diff" => Command::Diff { task },
        "take" => Command::Take { task },
        _ => Command::Release { task },
    })
}

/// Minutes as an operator types them, as the seconds the record stores.
///
/// Rejects everything that is not a length of time somebody spent: a negative
/// number, an infinity, and anything that would not fit the column. A review that
/// took no time at all is allowed — the ladder counts it, and zero is a
/// measurement.
fn minutes_as_seconds(raw: &str) -> Result<u32, CliError> {
    let minutes = raw
        .parse::<f64>()
        .map_err(|_| CliError::Usage(format!("{raw:?} is not a number of minutes")))?;
    let seconds = (minutes * 60.0).round();
    if !seconds.is_finite() || !(0.0..=f64::from(u32::MAX)).contains(&seconds) {
        return Err(CliError::Usage(format!(
            "{raw:?} is not a length of time somebody spent reviewing something"
        )));
    }
    // The range is checked immediately above, which is what the cast needs.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    Ok(seconds as u32)
}

/// The task `replay` names, if it names one.
///
/// ⚠ A bare `abcc replay` is the whole board's after-action rather than a usage
/// error, so the positional is **optional** — the two shapes answer different
/// questions and neither is the other's degenerate case.
fn replay_task(args: &[String]) -> Result<Option<TaskRef>, CliError> {
    match args {
        [] => Ok(None),
        [one] => task_ref(one).map(Some),
        _ => Err(CliError::Usage(
            "replay takes one task, or none for the whole board".to_owned(),
        )),
    }
}

/// `t42` and `42` are the same task. The prefix is what the id prints as, so
/// accepting it means an operator can paste back what the board showed them.
fn task_ref(raw: &str) -> Result<TaskRef, CliError> {
    let digits = raw.strip_prefix('t').unwrap_or(raw);
    digits
        .parse::<i64>()
        .ok()
        .filter(|n| *n > 0)
        .map(TaskRef)
        .ok_or_else(|| CliError::Usage(format!("{raw:?} is not a task id — they look like `t42`")))
}

fn number<T: std::str::FromStr>(raw: &str, flag: &str) -> Result<T, CliError> {
    raw.parse::<T>()
        .map_err(|_| CliError::Usage(format!("{flag} takes a whole number, not {raw:?}")))
}

fn seconds(raw: &str, flag: &str) -> Result<Duration, CliError> {
    let secs = raw
        .parse::<f64>()
        .ok()
        .filter(|s| s.is_finite() && *s > 0.0)
        .ok_or_else(|| CliError::Usage(format!("{flag} takes seconds, not {raw:?}")))?;
    Ok(Duration::from_secs_f64(secs))
}

fn take_level(args: &mut Vec<String>) -> Result<Option<u8>, CliError> {
    let Some(given) = take_flag(args, "--level")? else {
        return Ok(None);
    };
    match given.parse() {
        Ok(level @ 1..=10) => Ok(Some(level)),
        _ => Err(CliError::Usage(format!(
            "--level takes a number from 1 to 10, not {given:?}"
        ))),
    }
}

fn watch_args(args: &mut Vec<String>) -> Result<Command, CliError> {
    let theme = match take_flag(args, "--theme")?.as_deref() {
        None | Some("command") => Theme::Command,
        Some("classic") => Theme::Classic,
        Some(other) => {
            return Err(CliError::Usage(format!(
                "--theme takes `command` or `classic`, not {other:?}"
            )));
        }
    };
    no_positionals(args, "watch")?;
    Ok(Command::Watch { theme })
}

/// The web screen's choices, and the model its runs use.
fn serve_args(args: &mut Vec<String>) -> Result<Command, CliError> {
    let port = match take_flag(args, "--port")? {
        None => abcc_web::DEFAULT_PORT,
        Some(given) => given.parse().map_err(|_| {
            CliError::Usage(format!("--port takes a number up to 65535, not {given:?}"))
        })?,
    };
    let open = !take_switch(args, "--no-open");
    let run = Run {
        model: take_flag(args, "--model")?,
        base_url: take_flag(args, "--url")?,
        fingerprint: take_flag(args, "--fingerprint")?,
        ..Run::default()
    };
    no_positionals(args, "serve")?;
    Ok(Command::Serve { port, open, run })
}

fn checks_args(args: &mut Vec<String>) -> Result<Command, CliError> {
    let back = take_switch(args, "--default");
    let line = match &args[..] {
        [] => back.then(String::new),
        _ if back => {
            return Err(CliError::Usage(
                "checks takes a command, or --default".to_owned(),
            ));
        }
        _ => Some(one_positional(args, "checks", "one command, in quotes")?),
    };
    Ok(Command::Checks { line })
}

fn new_args(args: &mut Vec<String>) -> Result<Command, CliError> {
    let kind = take_flag(args, "--kind")?.unwrap_or_default();
    let kind = Kind::parse(&kind)
        .ok_or_else(|| CliError::Usage(format!("new needs --kind {}", Kind::WORDS)))?;
    let folder = one_positional(args, "new", "a folder")?.into();
    Ok(Command::New { folder, kind })
}

/// Remove `--flag value` wherever it appears and return the value.
fn take_flag(args: &mut Vec<String>, flag: &str) -> Result<Option<String>, CliError> {
    let Some(at) = args.iter().position(|a| a == flag) else {
        return Ok(None);
    };
    if at + 1 >= args.len() {
        return Err(CliError::Usage(format!("{flag} needs a value after it")));
    }
    args.remove(at);
    Ok(Some(args.remove(at)))
}

fn take_switch(args: &mut Vec<String>, flag: &str) -> bool {
    args.iter()
        .position(|a| a == flag)
        .is_some_and(|at| args.remove(at) == flag)
}

fn one_positional(args: &[String], verb: &str, wanted: &str) -> Result<String, CliError> {
    match args {
        [only] => Ok(only.clone()),
        [] => Err(CliError::Usage(format!("{verb} needs {wanted}"))),
        _ => Err(CliError::Usage(format!(
            "{verb} takes {wanted} and nothing else — quote it if it has spaces in it"
        ))),
    }
}

/// The flags `run` and `fleet` share, and the two `run` has to itself.
///
/// ⚠ `--task` and `--unit` are parsed only for `run`. Leaving them unparsed for
/// `fleet` makes `abcc fleet --task t42` an unknown-flag error rather than a flag
/// that is silently ignored — admission is a projection of the log, so naming a
/// task there would be a second answer to a question the board already answers,
/// and `--unit` names a slot in a fleet that has one (ADR-0020).
fn run_args(args: &mut Vec<String>, per_task: bool) -> Result<Run, CliError> {
    let verb = if per_task { "run" } else { "fleet" };
    let run = run_flags(args, per_task)?;
    no_positionals(args, verb)?;
    Ok(run)
}

/// `chat`: an optional first ask, `--title`, and every flag `run` takes.
fn chat_args(args: &mut Vec<String>) -> Result<Chat, CliError> {
    let title = take_flag(args, "--title")?;
    let run = run_flags(args, true)?;
    let prompt = match args.as_slice() {
        [] => None,
        [one] => Some(one.clone()),
        _ => {
            return Err(CliError::Usage(
                "chat takes one ask and nothing else — quote it if it has spaces in it".to_owned(),
            ));
        }
    };
    if prompt.is_some() && run.task.is_some() {
        return Err(CliError::Usage(
            "chat takes an ask for a new task, or --task for one on the board, not both".to_owned(),
        ));
    }
    Ok(Chat { prompt, title, run })
}

/// The flags themselves, leaving any positionals for the caller.
fn run_flags(args: &mut Vec<String>, per_task: bool) -> Result<Run, CliError> {
    Ok(Run {
        task: if per_task {
            take_flag(args, "--task")?
                .map(|t| task_ref(&t))
                .transpose()?
        } else {
            None
        },
        model: take_flag(args, "--model")?,
        base_url: take_flag(args, "--url")?,
        fingerprint: take_flag(args, "--fingerprint")?,
        unit: if per_task {
            take_flag(args, "--unit")?
                .map(|u| number(&u, "--unit"))
                .transpose()?
        } else {
            None
        },
        rounds: take_flag(args, "--rounds")?
            .map(|r| number(&r, "--rounds"))
            .transpose()?,
        idle_gap: take_flag(args, "--idle-gap")?
            .map(|g| seconds(&g, "--idle-gap"))
            .transpose()?,
        ceiling: take_flag(args, "--ceiling")?
            .map(|c| ceiling(&c))
            .transpose()?,
        reasoning_ceiling: take_flag(args, "--reasoning-ceiling")?
            .map(|r| number(&r, "--reasoning-ceiling"))
            .transpose()?,
        temperature: take_flag(args, "--temperature")?
            .map(|t| t.parse().map_err(CliError::Usage))
            .transpose()?,
        sampling: Sampling::default(),
        evict: take_switch(args, "--evict"),
    })
}

/// A ceiling, by the name the log and the refusals print.
///
/// ⚠ The error lists all four rather than only saying no: the operator who typed
/// `--ceiling readonly` needs the spelling, not a verdict.
fn ceiling(given: &str) -> Result<Tier, CliError> {
    given
        .parse()
        .map_err(|e: abcc_engine::UnknownTier| CliError::Usage(e.to_string()))
}

fn no_positionals(args: &[String], verb: &str) -> Result<(), CliError> {
    if args.is_empty() {
        Ok(())
    } else {
        Err(CliError::Usage(format!(
            "{verb} takes no arguments, and got {:?}",
            args[0]
        )))
    }
}

/// The one switch `board` takes.
///
/// Its own function for the reason stated on `paint_args`, which is measured
/// rather than stylistic: `parse` sits on clippy's 100-line ceiling, so a
/// four-line match arm is a lint error where a one-line one is not.
fn board_args(args: &mut Vec<String>) -> Result<Command, CliError> {
    let all = take_switch(args, "--all");
    no_positionals(args, "board")?;
    Ok(Command::Board { all })
}

/// Everything `paint` takes. Its own function because the parse is three flags
/// with three different shapes and `parse` is already at clippy's line ceiling —
/// a subcommand's arguments live beside the subcommand, not inside a match arm
/// that keeps growing.
fn paint_args(args: &mut Vec<String>) -> Result<Command, CliError> {
    let sprites = take_flag(args, "--sprites")?;
    let px = match take_flag(args, "--px")? {
        Some(v) => v
            .parse()
            .map_err(|_| CliError::Usage(format!("--px takes a number of pixels, not {v:?}")))?,
        // 🚨 **120, and the number is a judgement rather than a measurement.**
        // The W5 spike put the C&C band at 75-120 (F143) and David first chose
        // 100 from it — while looking at the `cto` poses, which are 161 px
        // across at that height. Those turned out to be unusable art (F565) and
        // the four that replaced them are 67 px across at the same setting, so
        // the same number drew a huddle in an empty field. Re-judged at the
        // corpus that is actually drawn: 200 too big, 100 too small — and the
        // 150 that came out of that pair was itself never looked at against
        // either of them. **120** is between the two the eye did reject and
        // inside the only measured band there is. ▶ It moves again when the
        // art does, and it is still a judgement.
        None => 120,
    };
    let size = match take_flag(args, "--size")? {
        Some(v) => {
            let bad = || CliError::Usage(format!("--size takes WxH, like 640x360, not {v:?}"));
            let (w, h) = v.split_once('x').ok_or_else(bad)?;
            (
                w.parse::<u32>().map_err(|_| bad())?,
                h.parse::<u32>().map_err(|_| bad())?,
            )
        }
        None => (640, 360),
    };
    let corpus = take_switch(args, "--corpus");
    let play = match take_flag(args, "--play")? {
        Some(v) => {
            let seconds: f64 = v.parse().map_err(|_| {
                CliError::Usage(format!("--play takes a number of seconds, not {v:?}"))
            })?;
            if !(seconds.is_finite() && seconds > 0.0) {
                return Err(CliError::Usage(format!(
                    "--play takes a number of seconds greater than zero, not {v:?}"
                )));
            }
            Some(Duration::from_secs_f64(seconds))
        }
        None => None,
    };
    let cell = match take_flag(args, "--cell")? {
        Some(v) => v.parse().map_err(|_| {
            CliError::Usage(format!("--cell takes a cell height in pixels, not {v:?}"))
        })?,
        // 🚨 **Short on purpose, and `paint::CELL` owns both the number
        // and the argument.** The guess used to be 20 — Windows Terminal at
        // 100% scale with its default font — described here as failing
        // visibly whichever way it was wrong. It does not: at David's 19 px
        // rows it reserved one row too few and the terminal clipped 18 px off
        // every frame in silence (F730). A guess is allowed to stand where a
        // probe that could hang is not, but only while the way it fails is the
        // one the operator can see.
        None => crate::paint::CELL,
    };
    if cell == 0 {
        return Err(CliError::Usage(
            "--cell takes a cell height in pixels, and a cell is not 0 px tall".to_owned(),
        ));
    }
    no_positionals(args, "paint")?;
    Ok(Command::Paint(Paint {
        sprites,
        px,
        size,
        corpus,
        play,
        cell,
    }))
}
