//! The profile of a JavaScript or TypeScript project.
//!
//! Such a project says itself how it is checked, in the scripts of its
//! `package.json`. So this is read from there, and nothing is run that the
//! project does not name.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::{Mutex, PoisonError};

use abcc_core::outcome::Reading;
use serde_json::Value;

use crate::workspace::{Standard, Toolchain};

const MANIFEST: &str = "package.json";

/// What `npm init` writes when nobody has thought about tests yet.
const NO_TEST: &str = "no test specified";

pub(crate) fn detect(root: &Path) -> Option<Toolchain> {
    let written = std::fs::read_to_string(root.join(MANIFEST)).ok()?;
    // One that can't be read is a broken project, and its own test run says so.
    let manifest: Value = serde_json::from_str(written.trim_start_matches('\u{feff}')).ok()?;
    let manager = manager(root, &manifest);
    let script = |name: &str| manifest["scripts"][name].as_str();
    let run = |name: &str| keep(&[manager, "run", name]);

    let test = match script("test") {
        Some(line) if !line.contains(NO_TEST) => keep(&[manager, "test"]),
        // Node's own runner finds `*.test.js` and a `test` folder by itself.
        _ => keep(&["node", "--test"]),
    };
    let types = ["typecheck", "type-check", "check-types", "tsc", "check"]
        .into_iter()
        .find(|name| script(name).is_some())
        // A build is the only thing that looks at the types in many projects.
        .or_else(|| script("build").map(|_| "build"));
    let lint = script("lint").map(|_| "lint");
    let standard: Vec<_> = types.into_iter().chain(lint).map(run).collect();

    Some(Toolchain {
        name: "node",
        witnesses: &[MANIFEST],
        test,
        diagnostics: types.or(lint).map_or(test, run),
        reading: Reading::Any,
        standard: (!standard.is_empty()).then(|| Standard {
            witnesses: &[MANIFEST],
            commands: keep_all(standard),
        }),
    })
}

/// The program that runs the scripts: the one whose lock file is there.
fn manager(root: &Path, manifest: &Value) -> &'static str {
    let named = manifest["packageManager"].as_str().unwrap_or_default();
    for (manager, locks) in [
        ("pnpm", &["pnpm-lock.yaml"][..]),
        ("yarn", &["yarn.lock"]),
        ("bun", &["bun.lock", "bun.lockb"]),
    ] {
        if named.starts_with(manager) || locks.iter().any(|l| root.join(l).exists()) {
            return manager;
        }
    }
    "npm"
}

type Command = &'static [&'static str];

/// A profile is made of words that live as long as the program. Every different
/// command is kept once, and a project has a handful of them.
pub(crate) fn keep(words: &[&str]) -> Command {
    static KEPT: Mutex<BTreeSet<Command>> = Mutex::new(BTreeSet::new());
    let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(command) = kept.iter().find(|c| **c == words) {
        return command;
    }
    let words: Vec<&'static str> = words
        .iter()
        .map(|w| &*Box::leak((*w).to_owned().into_boxed_str()))
        .collect();
    let command: Command = Box::leak(words.into_boxed_slice());
    kept.insert(command);
    command
}

fn keep_all(commands: Vec<Command>) -> &'static [Command] {
    static KEPT: Mutex<BTreeSet<&'static [Command]>> = Mutex::new(BTreeSet::new());
    let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(all) = kept.iter().find(|all| **all == commands) {
        return all;
    }
    let all: &'static [Command] = Box::leak(commands.into_boxed_slice());
    kept.insert(all);
    all
}
