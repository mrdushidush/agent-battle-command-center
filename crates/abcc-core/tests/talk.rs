//! The talk about a stuck task, read from the log.

use abcc_core::event::{Event, Logged};
use abcc_core::outcome::Claim;
use abcc_core::seq::{AttemptId, Seq, TaskId};
use abcc_core::talk::{Line, Standing, Talk, talks};
use abcc_core::task::{AbortReason, Command, TaskState};

const TASK: TaskId = TaskId::at(Seq::new(1));

fn read(events: Vec<Event>) -> Vec<Talk> {
    let logged = events.into_iter().zip(10..).map(|(event, n)| Logged {
        seq: Seq::new(n),
        at_ms: n,
        event,
    });
    talks(&logged.collect::<Vec<_>>())
}

fn says(text: &str) -> Event {
    Event::TalkSaid {
        task: TASK,
        text: text.to_owned(),
    }
}

fn answers(turn: i64, proposal: &str) -> Event {
    Event::TalkAnswered {
        task: TASK,
        turn: Seq::new(turn),
        text: "Because.".to_owned(),
        proposal: proposal.to_owned(),
        done: false,
    }
}

fn found(turn: i64, text: &str) -> Event {
    Event::ClaimRecorded {
        attempt: AttemptId::at(Seq::new(turn)),
        claim: Claim {
            by: "Engineering".to_owned(),
            text: text.to_owned(),
        },
    }
}

fn moved() -> Event {
    let reason = AbortReason::Operator {
        by: "somebody".to_owned(),
    };
    Event::TaskTransitioned {
        task: TASK,
        command: Command::Abort {
            reason: reason.clone(),
        },
        from: TaskState::Queued,
        to: TaskState::Aborted {
            reason,
            since: Seq::new(1),
        },
    }
}

#[test]
fn it_goes_back_and_forth_until_something_is_proposed() {
    let all = read(vec![
        says(""),
        found(10, "The loop ends too early."),
        found(10, "{\"notes\": \"\"}"),
        answers(10, ""),
        says("Then fix it"),
    ]);
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].found, "The loop ends too early.");
    assert_eq!(all[0].standing, Standing::Cto);
    assert_eq!(all[0].turn, Seq::new(14));
    assert_eq!(all[0].proposed(), None);

    let all = read(vec![says(""), answers(10, "Do this.")]);
    assert_eq!(all[0].standing, Standing::Operator);
    assert_eq!(all[0].proposed(), Some("Do this."));
    // Said something else since: the proposal does not count any more.
    let all = read(vec![says(""), answers(10, "Do this."), says("No, that")]);
    assert_eq!(all[0].proposed(), None);
}

#[test]
fn an_answer_to_something_else_is_none() {
    let late = read(vec![
        says("one"),
        Event::TalkClosed { task: TASK },
        says("two"),
        answers(10, "Do one."),
    ]);
    assert_eq!(late.len(), 2);
    assert_eq!(late[0].standing, Standing::Closed);
    assert_eq!(late[1].standing, Standing::Cto);
    assert_eq!(late[1].said, [Line::Operator("two".to_owned())]);
}

#[test]
fn whatever_moves_the_task_ends_the_talk() {
    let over = read(vec![says(""), answers(10, "Do this."), moved()]);
    assert_eq!(over[0].standing, Standing::Closed);
    assert_eq!(over[0].proposed(), None);
}
