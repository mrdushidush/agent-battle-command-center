//! What is not on the log, because it is only true now: the words the model is
//! writing, and whether this server has a run going.

use std::fmt::Write as _;
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::Serialize;

/// One piece of what the model is writing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Piece {
    Thinking {
        text: String,
    },
    Text {
        text: String,
    },
    /// A tool call has begun. Some servers send the call only when it is
    /// complete, so for a large file this is all there is to show for a while.
    Writing {
        tool: String,
    },
    /// The finished call, which runs next.
    Call {
        tool: String,
        arguments: String,
    },
}

/// What this server's own run is doing.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Status {
    pub running: bool,
    /// Why the last run did not start or broke off, as a sentence.
    pub trouble: Option<String>,
    /// The name of the model that is being loaded.
    pub loading: Option<String>,
    /// Finished work that somebody outside reads. That goes on beside the crew,
    /// so a new status of the run leaves it as it is.
    pub reviewing: Vec<Reading>,
}

/// One review that is going on, or that waits for the one before it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Reading {
    pub mission: i64,
    pub task: i64,
    pub by: String,
}

/// Written by the run, read by every open page.
#[derive(Default)]
pub struct Live(Mutex<Now>);

#[derive(Default)]
struct Now {
    turn: u64,
    pieces: Vec<Piece>,
    status: Status,
    changes: u64,
}

/// How much of it one page has already had.
#[derive(Default)]
pub(crate) struct Seen {
    turn: Option<u64>,
    pieces: usize,
    changes: Option<u64>,
}

impl Live {
    /// The model starts on something new: what it said before is over.
    pub fn turn(&self) {
        let mut now = self.locked();
        now.turn += 1;
        now.pieces.clear();
    }

    pub fn say(&self, piece: Piece) {
        self.locked().pieces.push(piece);
    }

    pub fn status(&self, status: Status) {
        let mut now = self.locked();
        let reviewing = std::mem::take(&mut now.status.reviewing);
        now.status = Status {
            reviewing,
            ..status
        };
        now.changes += 1;
    }

    pub fn reviewing(&self, reviewing: Vec<Reading>) {
        let mut now = self.locked();
        now.status.reviewing = reviewing;
        now.changes += 1;
    }

    /// Everything said in this turn, in as few pieces as it takes.
    #[must_use]
    pub fn said(&self) -> Vec<Piece> {
        joined(&self.locked().pieces)
    }

    /// What this page has not had yet, as server-sent events.
    pub(crate) fn news(&self, seen: &mut Seen) -> String {
        let now = self.locked();
        let mut text = String::new();
        let mut send = |name: &str, data: serde_json::Result<String>| {
            if let Ok(data) = data {
                let _ = write!(text, "event: {name}\ndata: {data}\n\n");
            }
        };
        if seen.changes != Some(now.changes) {
            seen.changes = Some(now.changes);
            send("status", serde_json::to_string(&now.status));
        }
        if seen.turn != Some(now.turn) {
            seen.turn = Some(now.turn);
            seen.pieces = 0;
            send("turn", serde_json::to_string(&now.turn));
        }
        if seen.pieces < now.pieces.len() {
            let new = joined(&now.pieces[seen.pieces..]);
            seen.pieces = now.pieces.len();
            send("said", serde_json::to_string(&new));
        }
        text
    }

    fn locked(&self) -> MutexGuard<'_, Now> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn joined(pieces: &[Piece]) -> Vec<Piece> {
    let mut all: Vec<Piece> = Vec::new();
    for piece in pieces {
        match (all.last_mut(), piece) {
            (Some(Piece::Thinking { text: so_far }), Piece::Thinking { text })
            | (Some(Piece::Text { text: so_far }), Piece::Text { text }) => so_far.push_str(text),
            _ => all.push(piece.clone()),
        }
    }
    all
}
