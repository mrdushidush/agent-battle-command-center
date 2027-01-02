//! The CTO about a stuck task: it reads the work that was left and proposes what
//! the crew should be told, and nothing else.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use abcc_core::attempt::{AttemptOutcome, Cause};
use abcc_core::event::{Control, Event};
use abcc_core::outcome::{Measurement, Outcome, Why};
use abcc_core::redact::Secrets;
use abcc_core::seq::{AttemptId, MissionId, Seq, TaskId, UnitId};
use abcc_core::talk::{Standing, Talk, talks};
use abcc_drive::plan::Planner;
use abcc_engine::control::ControlPoint;
use abcc_engine::provider::Role;
use abcc_engine::scripted::{Script, Scripted, Seen};
use abcc_engine::turn::Limits;
use abcc_store::Store;
use abcc_vcs::Repo;

const PROPOSES: &str = r#"{"notes": "", "to_the_operator": "It gives one and not two.",
    "the_crew_should": ["Make  one() give 2.", " "], "must_hold": ["one() is even."], "examples": ["one() gives 2"]}"#;
const ASKS: &str = r#"{"notes": "", "to_the_operator": "Two or three?",
    "the_crew_should": [], "must_hold": ["It is a number."], "examples": []}"#;

fn git(cwd: &Path, args: &[&str]) {
    let out = Command::new("git").current_dir(cwd).args(args).output();
    assert!(out.expect("git").status.success(), "git {args:?}");
}

struct Desk {
    _dir: tempfile::TempDir,
    root: PathBuf,
    worktrees: PathBuf,
    store: Store,
    task: TaskId,
    /// The newest snapshot.
    files: String,
}

/// A task that the crew left with a change that does not pass.
fn desk() -> Desk {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("subject");
    fs::create_dir_all(root.join("src")).expect("mkdir");
    git(dir.path(), &["init", "-q", "-b", "main", "subject"]);
    git(&root, &["config", "user.email", "test@example.invalid"]);
    git(&root, &["config", "user.name", "test"]);
    fs::write(root.join("src/lib.rs"), "pub fn one() -> u32 { 0 }\n").expect("write");
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "first"]);

    let mut store = Store::in_memory().expect("store");
    let title = "numbers".to_owned();
    let born = store.append(Event::MissionCreated { title }).expect("log");
    let born = store.append(Event::TaskCreated {
        mission: MissionId::at(born.seq),
        title: "one gives two".to_owned(),
        prompt: "make one() give 2".to_owned(),
    });
    let task = TaskId::at(born.expect("log").seq);
    let mut desk = Desk {
        worktrees: dir.path().join("worktrees"),
        _dir: dir,
        root,
        store,
        task,
        files: String::new(),
    };
    desk.snapshot("before");
    let attempt = desk.begins();
    fs::write(desk.root.join("src/lib.rs"), "pub fn one() -> u32 { 1 }\n").expect("write");
    desk.snapshot("after");
    git(&desk.root, &["checkout", "-q", "src/lib.rs"]);
    desk.is_refused(attempt, "acceptance", "left: 1, right: 2");
    desk.log(Event::ControlApplied {
        task,
        control: Control::Redirect {
            prompt: "and keep it short".to_owned(),
        },
    });
    desk.log(Event::OperatorPrompted {
        task,
        attempt,
        question: "The tests do not pass.".to_owned(),
    });
    desk
}

impl Desk {
    fn log(&mut self, event: Event) -> Seq {
        self.store.append(event).expect("log").seq
    }

    fn begins(&mut self) -> AttemptId {
        let attempt = self.log(Event::AttemptStarted {
            task: self.task,
            unit: UnitId(0),
            cause: Cause::Fresh,
            checkpoint_from: None,
        });
        AttemptId::at(attempt)
    }

    fn is_refused(&mut self, attempt: AttemptId, rung: &str, detail: &str) {
        let (rung, detail) = (rung.to_owned(), detail.to_owned());
        self.log(Event::RungRecorded {
            attempt,
            outcome: Outcome::Measured(Measurement {
                rung: rung.clone(),
                sha: self.files.clone(),
                exit: 1,
                counts: None,
                detail: detail.clone(),
            }),
        });
        self.log(Event::AttemptEnded {
            task: self.task,
            attempt,
            outcome: AttemptOutcome::Refused { rung, detail },
        });
    }

    fn snapshot(&mut self, name: &str) {
        let git_ref = format!("refs/abcc/test/{name}");
        let repo = Repo::open(&self.root).expect("repo");
        let sha = repo.checkpoint(&git_ref, name).expect("checkpoint");
        self.files = sha.to_string();
        self.log(Event::CheckpointTaken {
            task: self.task,
            sha: sha.to_string(),
            git_ref,
        });
    }

    fn says(&mut self, text: &str) {
        let (task, text) = (self.task, text.to_owned());
        self.log(Event::TalkSaid { task, text });
    }

    fn talk(&self) -> Talk {
        let log = self.store.read_from(Seq::ORIGIN, 1000).expect("log");
        talks(&log).pop().expect("a talk")
    }

    fn answer(&mut self, scripts: Vec<Script>, press: Option<Control>) -> Vec<Seen> {
        let talk = self.talk();
        let provider = Scripted::new(scripts);
        let repo = Repo::open(&self.root).expect("repo");
        let (mut control, handle) = ControlPoint::new();
        if let Some(press) = press {
            handle.request(press).expect("a listener");
        }
        Planner {
            store: &mut self.store,
            repo: &repo,
            provider: &provider,
            model: "a-model".to_owned(),
            worktrees: &self.worktrees,
            limits: Limits::default(),
            secrets: Secrets::default(),
        }
        .talk(&talk, &mut control)
        .expect("talk");
        provider.seen()
    }
}

fn told(seen: &Seen) -> String {
    let user = seen.messages.iter().filter(|m| m.role == Role::User);
    let all: Vec<_> = user.map(|m| m.content.clone()).collect();
    all.join("\n")
}

#[test]
fn the_cto_reads_what_the_crew_left_and_proposes() {
    let mut desk = desk();
    desk.says("");
    let seen = desk.answer(
        vec![
            Script::calls("1", "read_file", r#"{"path": "src/lib.rs"}"#),
            Script::says("one() gives 1"),
            Script::says(PROPOSES),
        ],
        None,
    );
    let first = told(&seen[0]);
    for known in [
        "make one() give 2",
        "and keep it short",
        "The tests do not pass.",
        "left: 1, right: 2",
        "+pub fn one() -> u32 { 1 }",
        "The operator: What went wrong?",
    ] {
        assert!(first.contains(known), "{known} is not in {first}");
    }
    // The work of the crew, and not what is in the operator's folder.
    let read = format!("{:?}", seen[1].messages);
    assert!(read.contains("1: pub fn one() -> u32 { 1 }") || read.contains("{ 1 }"));
    assert!(told(&seen[2]).contains("one() gives 1"));

    let talk = desk.talk();
    assert_eq!(talk.standing, Standing::Operator);
    assert_eq!(talk.found, "one() gives 1");
    assert_eq!(
        talk.proposed(),
        Some(
            "What to do now:\n\n- Make one() give 2.\n\nWhat has to be true of it:\n\n\
             - one() is even.\n\nExamples:\n\n- one() gives 2"
        )
    );
    // Nothing of it is left on the disk.
    assert_eq!(fs::read_dir(&desk.worktrees).expect("dir").count(), 0);
}

/// A try that changes nothing is refused for that, and no test runs. The words of
/// the last test are still true then, and without them wrong work looks done.
#[test]
fn what_the_tests_said_still_counts_after_a_try_that_changed_nothing() {
    let mut desk = desk();
    let idle = desk.begins();
    desk.is_refused(idle, "structural", "it changed no file");
    desk.says("");
    let seen = desk.answer(vec![Script::says("x"), Script::says(ASKS)], None);
    let first = told(&seen[0]);
    let order = [
        "Did the last try change any file?",
        "it changed no file",
        "This is about the files as they are now",
        "Do the project's tests pass?",
        "left: 1, right: 2",
    ];
    let places = order.map(|said| first.find(said).expect(said));
    assert!(places.is_sorted(), "{first}");
    assert!(!first.contains("have never run"));
}

/// Somebody paused the crew or told it something else. No check ran then, and the
/// words of the tests from before that are the newest there are.
#[test]
fn a_try_that_was_stopped_hides_nothing_from_the_cto() {
    for changes in [false, true] {
        let mut desk = desk();
        let paused = desk.begins();
        let gives = if changes { 3 } else { 1 };
        let text = format!("pub fn one() -> u32 {{ {gives} }}\n");
        fs::write(desk.root.join("src/lib.rs"), text).expect("write");
        desk.snapshot("paused");
        let (task, outcome) = (desk.task, AttemptOutcome::Uncertain { why: stopped() });
        desk.log(Event::AttemptEnded {
            task,
            attempt: paused,
            outcome,
        });
        let idle = desk.begins();
        desk.is_refused(idle, "structural", "it changed no file");
        git(&desk.root, &["checkout", "-q", "src/lib.rs"]);
        desk.says("");
        let seen = desk.answer(vec![Script::says("x"), Script::says(ASKS)], None);
        let first = told(&seen[0]);
        assert!(first.contains("left: 1, right: 2"), "{first}");
        assert_eq!(first.contains("The files were changed after this"), changes);
        assert_eq!(
            first.contains("This is about the files as they are now"),
            !changes
        );
    }
}

fn stopped() -> Why {
    Why::Cancelled {
        by: "the operator".to_owned(),
    }
}

#[test]
fn what_the_operator_wants_is_not_lost_when_an_answer_fails() {
    let mut desk = desk();
    desk.says("Round it up");
    let none = || Script::says("nothing");
    desk.answer(vec![Script::says("x"), none(), none()], None);
    desk.says("");
    let seen = desk.answer(vec![Script::says("x"), Script::says(PROPOSES)], None);
    for call in &seen {
        assert!(told(call).contains("> Round it up\n"), "{}", told(call));
    }
    // Answered, it is not said as if it were new.
    desk.says("");
    let seen = desk.answer(vec![Script::says("x"), Script::says(ASKS)], None);
    assert!(!told(&seen[0]).contains("> Round it up\n"));
}

fn last_answer(desk: &Desk) -> (bool, bool) {
    let log = desk.store.read_from(Seq::ORIGIN, 1000).expect("log");
    let last = log.into_iter().rev().find_map(|l| match l.event {
        Event::TalkAnswered { done, proposal, .. } => Some((done, proposal.is_empty())),
        _ => None,
    });
    last.expect("an answer")
}

/// With something left to do it is not done, whatever the model says.
#[test]
fn done_is_only_what_leaves_nothing_to_do() {
    let says = |it_is: &str, crew: &str| {
        Script::says(&format!(
            r#"{{"notes": "", "it_is": "{it_is}", "to_the_operator": "So.",
                "the_crew_should": [{crew}], "must_hold": ["It is right."], "examples": []}}"#
        ))
    };
    let mut desk = desk();
    for (it_is, crew, done) in [
        ("done", "", true),
        ("done", r#""Write a test.""#, false),
        ("for_the_operator_to_decide", "", false),
    ] {
        desk.says("close it");
        let seen = desk.answer(vec![Script::says("x"), says(it_is, crew)], None);
        assert!(told(&seen[1]).contains("Close it as done"));
        assert_eq!(last_answer(&desk), (done, crew.is_empty()), "{it_is}");
    }
}

/// Right or wrong, it can't be put into the project any more. Told so in words, the real
/// model still said that the task can be closed, so it can't answer with "done" alone.
#[test]
fn the_cto_knows_when_the_work_does_not_fit_any_more() {
    let mut desk = desk();
    let asked = |seen: &[Seen]| seen[1].schema.as_ref().map(|s| s.json).expect("a form");
    desk.says("close it");
    let seen = desk.answer(vec![Script::says("x"), Script::says(ASKS)], None);
    assert!(asked(&seen).contains(r#"["done", "to_be_changed""#));

    fs::write(desk.root.join("src/lib.rs"), "pub fn one() -> u32 { 9 }\n").expect("write");
    git(&desk.root, &["commit", "-qam", "other work"]);
    desk.says("close it");
    let fits_not = r#"{"notes": "", "it_is": "done_but_it_does_not_fit_any_more",
        "to_the_operator": "So.", "the_crew_should": ["No changes are needed."],
        "must_hold": [], "examples": []}"#;
    let seen = desk.answer(vec![Script::says("x"), Script::says(fits_not)], None);
    let all = told(&seen[1]);
    assert!(
        all.contains("it changed src/lib.rs in the same place"),
        "{all}"
    );
    assert!(all.contains("the button Do it again") && !all.contains("Close it as done"));
    assert!(asked(&seen).contains(r#"["done_but_it_does_not_fit_any_more", "to_be_changed""#));
    assert_eq!(last_answer(&desk), (true, true));
}

#[test]
fn a_question_proposes_nothing_and_the_talk_goes_on() {
    let mut desk = desk();
    desk.says("What now?");
    desk.answer(vec![Script::says("found it"), Script::says(ASKS)], None);
    assert_eq!(desk.talk().standing, Standing::Operator);
    assert_eq!(desk.talk().proposed(), None);

    desk.says("Two");
    let seen = desk.answer(vec![Script::says("same"), Script::says(PROPOSES)], None);
    let first = told(&seen[0]);
    let order = [
        "The operator: What now?",
        "You: Two or three?",
        "The operator: Two",
    ];
    let places = order.map(|said| first.find(said).expect(said));
    assert!(places.is_sorted(), "{first}");
    assert!(first.contains("found it"));
    // What was said last stands at the end of both, where it is not overlooked.
    for call in &seen {
        assert!(told(call).contains("is this:\n\n> Two\n"), "{}", told(call));
    }
    assert!(desk.talk().proposed().is_some());
}

#[test]
fn an_answer_that_is_none_is_asked_for_once_more_and_then_said() {
    let mut desk = desk();
    desk.says("");
    let none = || Script::says(r#"{"to_the_operator": " "}"#);
    desk.answer(vec![Script::says("x"), none(), Script::says(ASKS)], None);
    assert_eq!(desk.talk().said.len(), 2);

    desk.says("");
    desk.answer(vec![Script::says("x"), none(), none()], None);
    let said = format!("{:?}", desk.talk().said);
    assert!(said.contains("The answer was empty."), "{said}");
    assert_eq!(desk.talk().standing, Standing::Operator);

    desk.says("");
    let seen = desk.answer(vec![Script::says("x"), Script::says(ASKS)], None);
    assert!(told(&seen[0]).contains("The operator: Please try that again."));
}

#[test]
fn a_key_in_what_the_cto_says_stays_out_of_the_log() {
    let key = format!("AKIA{}", "A1B2C3D4E5F6G7H8");
    let mut desk = desk();
    desk.says("");
    // The form is wrong both times, and the reason quotes what came instead.
    let none = || Script::says(&format!("\"{key}\""));
    let notes = Script::says(&format!("the key {key} is in it"));
    desk.answer(vec![notes, none(), none()], None);
    let log = desk.store.read_from(Seq::ORIGIN, 1000).expect("log");
    let said = format!("{log:?}");
    assert!(said.contains("TalkFailed"), "{said}");
    assert!(!said.contains(&key), "{said}");
}

#[test]
fn a_folder_that_a_killed_program_left_is_not_in_the_way() {
    let mut desk = desk();
    desk.says("");
    let repo = Repo::open(&desk.root).expect("repo");
    let sha = repo
        .checkpoint("refs/abcc/test/x", "x")
        .expect("checkpoint");
    let at = desk.talk().turn.get();
    let (task, trees) = (desk.task, desk.worktrees.clone());
    fs::create_dir_all(&trees).expect("dir");
    for name in [format!("talk-{task}-{at}"), format!("talk-{task}0-{at}")] {
        let left = repo.open_worktree(&trees.join(name), &sha);
        drop(left.expect("a worktree"));
    }
    desk.answer(vec![Script::says("x"), Script::says(ASKS)], None);
    assert_eq!(desk.talk().standing, Standing::Operator);
    // Only the one that is about the same task is gone.
    let mut left = fs::read_dir(&trees).expect("dir").flatten();
    let name = left.next().expect("one").file_name();
    assert_eq!(name.to_str(), Some(format!("talk-{task}0-{at}").as_str()));
    assert!(left.next().is_none());
}

#[test]
fn stopped_it_says_nothing() {
    let mut desk = desk();
    desk.says("");
    desk.answer(vec![Script::says("x")], Some(Control::Kill));
    assert_eq!(desk.talk().standing, Standing::Cto);
    assert_eq!(desk.talk().said.len(), 1);
}
