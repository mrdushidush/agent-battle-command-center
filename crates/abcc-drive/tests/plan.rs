//! The CTO: an order becomes questions or tasks, and nothing else.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use abcc_core::event::{Control, Event};
use abcc_core::order::{Order, Said, Standing, orders};
use abcc_core::redact::Secrets;
use abcc_core::seq::{MissionId, Seq};
use abcc_drive::plan::Planner;
use abcc_engine::control::ControlPoint;
use abcc_engine::provider::Role;
use abcc_engine::scripted::{Script, Scripted, Seen};
use abcc_engine::turn::Limits;
use abcc_store::Store;
use abcc_vcs::Repo;

const PLAN: &str = r#"{"questions": [], "summary": "Two  parts.", "tasks": [
    {"title": "Add two", "parts": [{"file": "src/lib.rs", "kind": "code", "name": "two() -> u32", "gives": "The  number."}],
     "must_hold": ["It is even.", " "], "examples": ["two() gives 2"], "level": 2},
    {"title": "Add three", "parts": [{"file": "src/lib.rs", "name": "three()", "gives": ""}], "level": 40}]}"#;
const QUESTIONS: &str = r#"{"questions": [{"question": "Which colour?", "suggestions": ["red", "blue"]}],
    "summary": "", "tasks": []}"#;

fn git(cwd: &Path, args: &[&str]) {
    let out = Command::new("git").current_dir(cwd).args(args).output();
    assert!(out.expect("git").status.success(), "git {args:?}");
}

struct Desk {
    _dir: tempfile::TempDir,
    root: PathBuf,
    worktrees: PathBuf,
    store: Store,
    mission: MissionId,
}

fn desk() -> Desk {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("subject");
    fs::create_dir_all(root.join("src")).expect("mkdir");
    git(dir.path(), &["init", "-q", "-b", "main", "subject"]);
    git(&root, &["config", "user.email", "test@example.invalid"]);
    git(&root, &["config", "user.name", "test"]);
    fs::write(root.join("src/lib.rs"), "pub fn one() {}\n").expect("write");
    fs::write(root.join(".gitignore"), "passwords.txt\n").expect("write");
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "first"]);
    fs::write(root.join("passwords.txt"), "hunter2\n").expect("write");

    let mut store = Store::in_memory().expect("store");
    let title = "More numbers".to_owned();
    let born = store.append(Event::MissionCreated { title }).expect("log");
    let mission = MissionId::at(born.seq);
    store
        .append(Event::OrderGiven {
            mission,
            text: "More numbers, please".to_owned(),
        })
        .expect("log");
    Desk {
        worktrees: dir.path().join("worktrees"),
        _dir: dir,
        root,
        store,
        mission,
    }
}

impl Desk {
    fn order(&self) -> Order {
        let log = self.store.read_from(Seq::ORIGIN, 1000).expect("log");
        orders(&log).pop().expect("an order")
    }

    fn reply(&mut self, text: &str) {
        let (mission, text) = (self.mission, text.to_owned());
        self.store
            .append(Event::PlanReplied { mission, text })
            .expect("log");
    }

    fn plan(&mut self, scripts: Vec<Script>, press: Option<Control>) -> Vec<Seen> {
        let order = self.order();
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
        .plan(&order, &mut control)
        .expect("plan");
        provider.seen()
    }
}

fn told(seen: &Seen) -> String {
    let user = seen.messages.iter().filter(|m| m.role == Role::User);
    user.map(|m| m.content.clone())
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn an_order_becomes_tasks_that_wait_for_a_yes() {
    let mut desk = desk();
    let seen = desk.plan(
        vec![
            Script::calls("1", "read_file", r#"{"path": "passwords.txt"}"#),
            Script::says("src/lib.rs has one()"),
            Script::says(PLAN),
        ],
        None,
    );
    let order = desk.order();
    assert_eq!(order.standing, Standing::Operator);
    assert_eq!(order.found, "src/lib.rs has one()");
    let tasks = order.proposed().expect("a plan");
    let brief = tasks.iter().map(|t| (t.title.as_str(), t.level));
    assert_eq!(
        brief.collect::<Vec<_>>(),
        [("Add two", 2), ("Add three", 10)]
    );
    assert_eq!(
        tasks[0].prompt,
        "What will be there:\n\n- src/lib.rs: two() -> u32: The number.\n\n\
         What has to be true of it:\n\n- It is even.\n\nExamples:\n\n- two() gives 2\n\n\
         Write tests for all of this, where the project keeps its tests."
    );
    assert!(tasks[1].prompt.contains("- src/lib.rs: three()\n"));
    assert!(matches!(&order.said[..], [Said::Planned { summary, .. }] if summary == "Two parts."));
    // Nothing is on the board, and nothing was touched.
    assert!(desk.store.tasks().expect("tasks").is_empty());
    assert_eq!(fs::read_dir(&desk.worktrees).expect("dir").count(), 0);

    assert!(told(&seen[0]).contains("More numbers, please"));
    // It read a snapshot, where a file that git ignores does not exist.
    let all = format!("{seen:?}");
    assert!(!all.contains("hunter2"), "{all}");
    assert!(told(&seen[2]).contains("src/lib.rs has one()"));
}

/// The champion made three tasks of one function: the code, the tests, the export.
#[test]
fn tests_and_declarations_are_no_tasks_of_their_own() {
    let plan = |kinds: &[&str]| {
        let mut desk = desk();
        let task = |(n, kind): (usize, &&str)| {
            format!(
                r#"{{"title": "{kind}", "level": {n}, "must_hold": ["rule {n}"],
                    "parts": [{{"file": "src/lib.rs", "kind": "{kind}", "name": "part {n}", "gives": ""}}]}}"#
            )
        };
        let tasks: Vec<String> = kinds.iter().enumerate().map(task).collect();
        let plan = format!(r#"{{"summary": "", "tasks": [{}]}}"#, tasks.join(","));
        desk.plan(vec![Script::says("a lib"), Script::says(&plan)], None);
        let order = desk.order();
        let tasks = order.proposed().expect("a plan");
        let told: String = tasks.iter().map(|t| t.prompt.as_str()).collect();
        for n in 0..kinds.len() {
            assert!(told.contains(&format!("part {n}")) && told.contains(&format!("rule {n}")));
        }
        let titles = tasks.iter().map(|t| format!("{} {}", t.title, t.level));
        titles.collect::<Vec<_>>().join(", ")
    };
    assert_eq!(plan(&["code", "tests", "declaration"]), "code 2");
    assert_eq!(plan(&["declaration", "code", "other"]), "code 1, other 2");
    assert_eq!(plan(&["tests", "tests"]), "tests 1");
    assert_eq!(plan(&["code", "code"]), "code 1, code 1");
}

/// 2027-01-01: three tasks were asked for and a fourth for QA, and the plan had two
/// without a word about it.
#[test]
fn the_operator_says_how_many_tasks_there_are() {
    let tests = r#"{"title": "Tests for all of it", "parts": [{"file": "tests/all.rs", "kind": "tests", "name": "all"}], "level": 2}"#;
    let answer = |wanted: u32, why: &str| {
        let code = r#"{"title": "Add two", "parts": [{"file": "src/lib.rs", "kind": "code", "name": "two()"}], "level": 2}"#;
        Script::says(&format!(
            r#"{{"questions": [], "tasks_asked_for": {wanted}, "they_will_get": "You will get two.", "tasks": [{code}, {tests}], "why_another_number": "{why}"}}"#
        ))
    };
    let plan = |words: &str, script: Script| {
        let mut desk = desk();
        desk.plan(vec![Script::says("found"), Script::says(QUESTIONS)], None);
        desk.reply(words);
        desk.plan(vec![Script::says("found"), script], None);
        let order = desk.order();
        let Some(Said::Planned { summary, tasks }) = order.said.last() else {
            panic!("no plan: {:?}", order.said);
        };
        (summary.clone(), tasks.len())
    };
    let usual = "You will get two.".to_owned();
    // The last one only tests, and stays a task because they asked for it.
    assert_eq!(
        plan("Two tasks, the last one tests it", answer(2, "")),
        (usual.clone(), 2)
    );
    assert_eq!(
        plan("Make it 4 tasks", answer(4, "There is  not more to do.")).0,
        "You will get two. You asked for 4 tasks, and these are 2. There is not more to do."
    );
    assert!(
        plan("Make it 4 tasks", answer(4, ""))
            .0
            .contains("does not say why")
    );
    // Nobody spoke of a number: the model made it up, and the usual cut counts.
    for words in ["Red", "A button for this task", "Support Python 5"] {
        assert_eq!(plan(words, answer(5, "")), (usual.clone(), 1), "{words}");
    }
    let asked = "break it into 3 tasks. Then one qa task to review all of them";
    assert!(
        plan(asked, answer(4, "No."))
            .0
            .contains("You asked for 4 tasks")
    );
}

#[test]
fn it_asks_once_and_plans_with_the_answer() {
    let mut desk = desk();
    desk.plan(vec![Script::says("a lib"), Script::says(QUESTIONS)], None);
    let order = desk.order();
    assert_eq!(order.standing, Standing::Operator);
    assert!(order.proposed().is_none());
    assert!(matches!(&order.said[..], [Said::Asked(q)] if q[0].suggestions == ["red", "blue"]));

    desk.reply("Which colour? Green.");
    assert_eq!(desk.order().standing, Standing::Plan);
    // Questions again, although it may not: they are left out, and then there is
    // no plan in it.
    let asks = || Script::says(QUESTIONS);
    let seen = desk.plan(vec![Script::says("a lib"), asks(), asks()], None);
    assert!(told(&seen[0]).contains("Green."));
    assert!(told(&seen[1]).contains("can't ask anything any more"));
    assert!(matches!(desk.order().said.last(), Some(Said::Failed(_))));

    desk.reply("");
    desk.plan(vec![Script::says("a lib"), Script::says(PLAN)], None);
    assert_eq!(desk.order().proposed().map(<[_]>::len), Some(2));
    // What should be different in it goes the same way.
    desk.reply("Only the first one");
    let seen = desk.plan(vec![Script::says("a lib"), Script::says(PLAN)], None);
    assert!(told(&seen[1]).contains("1. Add two"));
    assert!(told(&seen[1]).contains("Only the first one"));
}

#[test]
fn a_plan_that_can_not_be_read_is_tried_twice_and_says_so() {
    let mut desk = desk();
    let bad = || Script::says("Sure! 1. Add");
    desk.plan(vec![Script::says("a lib"), bad(), bad()], None);
    let order = desk.order();
    assert_eq!(order.standing, Standing::Operator);
    assert!(matches!(&order.said[..], [Said::Failed(why)] if why.contains("can't be read")));

    desk.reply("");
    desk.plan(vec![Script::says("a lib"), bad(), Script::says(PLAN)], None);
    assert!(desk.order().proposed().is_some());
}

#[test]
fn the_operator_can_stop_it() {
    let mut desk = desk();
    desk.plan(
        vec![Script::says("a lib"), Script::says(PLAN)],
        Some(Control::Kill),
    );
    assert_eq!(desk.order().standing, Standing::Plan);
    assert_eq!(fs::read_dir(&desk.worktrees).expect("dir").count(), 0);
    let mission = desk.mission;
    let closed = Event::OrderClosed {
        mission,
        begun: false,
    };
    desk.store.append(closed).expect("log");
    assert_eq!(desk.order().standing, Standing::Closed);
}
