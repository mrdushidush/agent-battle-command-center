//! QA reads all tasks of an order together, at the end.

use super::*;
use crate::reviews::{allow_until, kinds};

/// What the pretend QA always says. The letters of a key are in it in two parts,
/// which the model's answer puts together.
pub(super) const REPORT: &str = concat!(
    r#"{"tried": [], "verdict": "The sum is missing. AKIA"#,
    r#"A1B2C3D4E5F6G7H8", "findings": [{"place": "notes.txt:2", "problem": "#,
    r#""Nobody adds it up", "shows": "You look for it.", "serious": true}]}"#
);

/// An order with these tasks on the board, each one after the one before.
fn order(page: &Page, words: &str, tasks: &[&str]) -> Vec<TaskId> {
    let mut store = page.log();
    let title = "Lines".to_owned();
    let born = store.append(Event::MissionCreated { title });
    let mission = MissionId::at(born.expect("mission").seq);
    let text = words.to_owned();
    for event in [
        Event::OrderGiven { mission, text },
        Event::OrderClosed {
            mission,
            begun: true,
        },
    ] {
        store.append(event).expect("order");
    }
    let mut all = Vec::new();
    for title in tasks {
        all.push(after(page, mission, title, all.last().copied()));
    }
    all
}

/// A crew that wins every task, after a yes to its command.
fn winners() -> (Arc<Brain>, Page) {
    let (brain, base) = Brain::start(&[MODEL], Mood::Runs("echo two >> notes.txt"));
    let page = Page::open(&base);
    page.do_press(&json!({"order": "checks", "line": "echo '1 passed' && grep -q two notes.txt"}));
    (brain, page)
}

fn heard(events: &[(Seq, Event)], kind: &str) -> usize {
    events.iter().filter(|(_, e)| e.kind() == kind).count()
}

fn reports(page: &Page) -> Vec<Event> {
    let all = page.events().into_iter().map(|(_, e)| e);
    all.filter(|e| e.kind() == "whole_read").collect()
}

/// One report, about all of it, after the last task. It sends nothing back.
#[test]
fn qa_reads_a_whole_order_and_decides_nothing() {
    let (brain, page) = winners();
    let tasks = order(
        &page,
        "Write lines and add them up",
        &["a line", "one more"],
    );
    page.do_press(&json!({"order": "start"}));
    allow_until(&page, "a report", |all| heard(all, "whole_read") == 1);
    assert_eq!(page.over(), None);

    let all = reports(&page);
    let [
        Event::WholeRead {
            task,
            verdict,
            findings,
            why,
            ..
        },
    ] = &all[..]
    else {
        panic!("{all:?}")
    };
    assert_eq!((*task, why.as_str()), (tasks[1], ""));
    assert!(verdict.starts_with("The sum is missing."), "{verdict}");
    assert!(!verdict.contains("AKIA"), "a key goes on no log: {verdict}");
    assert!(findings[0].serious);
    for words in [
        "Write lines and add them up",
        "1. a line",
        "2. one more",
        "+two",
    ] {
        assert!(brain.was_told(words), "{words}");
    }
    assert_eq!(brain.times_told("An order is done"), 1);
    for task in tasks {
        let state = page.state(task);
        assert!(matches!(state, TaskState::Accomplished { .. }), "{state:?}");
    }
    assert_eq!(kinds(&page, "sent_back"), 0);

    // It is not read again only because the crew sets off again.
    page.do_press(&json!({"order": "start"}));
    assert_eq!(page.over(), None);
    assert_eq!(reports(&page).len(), 1);
}

/// It was read when it was done, by the checks and by QA.
#[test]
fn one_task_is_no_whole_order() {
    let (brain, page) = winners();
    order(&page, "Write a line", &["a line"]);
    page.do_press(&json!({"order": "start"}));
    allow_until(&page, "the end", |all| {
        heard(all, "attempt_ended") == 1
            && page.told("status").is_some_and(|s| s["running"] == false)
    });
    assert!(reports(&page).is_empty());
    assert!(!brain.was_told("An order is done"));
}

/// What the operator wants comes first, and the report comes after that.
#[test]
fn qa_steps_aside_for_an_order() {
    let (brain, page) = winners();
    order(&page, "THINK LONG", &["a line", "one more"]);
    page.do_press(&json!({"order": "start"}));
    let reads = |all: &[(Seq, Event)]| heard(all, "whole_asked") == 1;
    allow_until(&page, "QA to read", reads);
    wait("the model to hear it", || {
        brain.was_told("An order is done").then_some(())
    });

    page.do_press(&json!({"order": "give", "text": "another line", "plan": false}));
    allow_until(&page, "both reports", |all| heard(all, "whole_read") == 2);
    assert_eq!(page.over(), None);
    let whys = reports(&page).into_iter().map(|e| match e {
        Event::WholeRead { why, .. } => why,
        _ => unreachable!(),
    });
    let whys: Vec<String> = whys.collect();
    assert!(whys[0].contains("QA reads it after that"), "{whys:?}");
    assert_eq!(whys[1], "");
    // The new task was won in between.
    let events = page.events();
    let at = |kind: &str| events.iter().rposition(|(_, e)| e.kind() == kind);
    assert!(at("attempt_ended") < at("whole_asked"));
    assert_eq!(heard(&events, "attempt_ended"), 3);
}

/// The program was closed while QA read, or before it got around to it again.
#[test]
fn what_was_not_finished_is_read_by_the_next_run() {
    for broke_off in [true, false] {
        let (brain, page) = winners();
        let [(_, _), (second, attempt)] = two_parts(&page);
        let mission = ordered(&page);
        let attempt = AttemptId::at(Seq::new(attempt));
        let mut store = page.log();
        let task = second;
        let asked = Event::WholeAsked {
            mission,
            task,
            attempt,
        };
        store.append(asked).expect("asked");
        if !broke_off {
            let put_off = Event::WholeRead {
                mission,
                task,
                attempt,
                verdict: String::new(),
                findings: Vec::new(),
                why: "Something else came first. QA reads it after that.".to_owned(),
            };
            store.append(put_off).expect("put off");
        }
        page.do_press(&json!({"order": "start"}));
        assert_eq!(page.over(), None);
        let Some(Event::WholeRead { why, findings, .. }) = reports(&page).pop() else {
            panic!("no report")
        };
        assert_eq!((why.as_str(), findings.len()), ("", 1));
        assert!(brain.was_told("the first file"));

        page.do_press(&json!({"order": "start"}));
        assert_eq!(page.over(), None);
        assert_eq!(brain.times_told("An order is done"), 1);
    }
}

/// Somebody who has seen enough does not have to wait for it, nor does it come later.
#[test]
fn nobody_has_to_wait_for_qa() {
    for accepts in [true, false] {
        let (brain, page) = winners();
        let tasks = order(&page, "THINK LONG", &["a line", "one more"]);
        page.do_press(&json!({"order": "start"}));
        allow_until(&page, "QA to read", |all| heard(all, "whole_asked") == 1);
        wait("the model to hear it", || {
            brain.was_told("An order is done").then_some(())
        });
        let last = tasks[1].born().get();
        if accepts {
            let attempt = page.result(last).1["attempt"].clone();
            page.do_press(&json!({"order": "accept", "task": last, "attempt": attempt}));
        } else {
            let mission = ordered(&page).born().get();
            let skip = json!({"order": "skip", "mission": mission});
            assert_eq!(page.press(&skip).0, 409, "that is the reviewer's");
            page.do_press(&json!({"order": "skip_whole", "mission": mission}));
        }
        assert_eq!(page.over(), None);
        page.do_press(&json!({"order": "start"}));
        assert_eq!(page.over(), None);
        assert_eq!(reports(&page).len(), 1);
        assert_eq!(brain.times_told("An order is done"), 1);
    }
}
