//! JavaScript and TypeScript projects, and checks that the operator typed in.

use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use abcc_core::outcome::{Outcome, Why};
use abcc_engine::child::{Spawn, ToolChild};
use abcc_engine::provider::ToolCall;
use abcc_engine::tools::TOOLS;
use abcc_engine::workspace::{Toolchain, Workspace};
use abcc_engine::{ToolResult, Tools};

fn project(manifest: &str) -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("tempdir");
    fs::write(dir.path().join("package.json"), manifest).expect("package.json");
    dir
}

fn spelled(dir: &Path) -> Vec<String> {
    Toolchain::detect(dir).expect("a profile").spelled(dir)
}

fn run(workspace: &Workspace, tool: &str, arguments: &str) -> ToolResult {
    let spec = TOOLS.iter().find(|t| t.name == tool).expect("tool");
    let call = ToolCall {
        id: "1".into(),
        tool: tool.into(),
        arguments: arguments.into(),
    };
    workspace.run(spec, &call)
}

/// What the gate would make of this output.
fn read(dir: &Path, exit: i32, out: &str) -> Outcome {
    let profile = Toolchain::detect(dir).expect("a profile");
    profile.reading.classify("acceptance", "sha", exit, out)
}

fn counted(outcome: &Outcome) -> Option<(u32, u32, u32)> {
    match outcome {
        Outcome::Measured(m) => m.counts.as_ref().map(|c| (c.run, c.passed, c.failed)),
        Outcome::Unmeasured { .. } => None,
    }
}

#[test]
fn a_project_is_checked_by_the_scripts_it_names() {
    let dir = project(
        r#"{"scripts": {"test": "vitest", "build": "tsc -b && vite build", "lint": "eslint ."}}"#,
    );
    let at = dir.path();
    assert_eq!(spelled(at), ["npm test", "npm run build", "npm run lint"]);
    fs::write(at.join("pnpm-lock.yaml"), "").expect("lock");
    assert_eq!(
        spelled(at),
        ["pnpm test", "pnpm run build", "pnpm run lint"]
    );

    let dir = project(
        r#"{"packageManager": "yarn@4.1.0", "scripts": {"test": "jest", "build": "x", "typecheck": "tsc"}}"#,
    );
    assert_eq!(spelled(dir.path()), ["yarn test", "yarn run typecheck"]);

    // nobody has thought about tests here yet
    for manifest in [
        "{}",
        r#"{"scripts": {"test": "echo \"Error: no test specified\" && exit 1"}}"#,
    ] {
        assert_eq!(spelled(project(manifest).path()), ["node --test"]);
    }
    assert_eq!(Toolchain::detect(project("{ not json").path()), None);
}

#[test]
fn the_runners_are_read_by_their_last_lines() {
    let dir = project("{}");
    let counts = |exit, out| counted(&read(dir.path(), exit, out));
    for (out, expected) in [
        (
            " Test Files  2 passed (2)\n      Tests  75 passed (75)\n   Start at  01:02:03",
            (75, 75, 0),
        ),
        (
            "\u{1b}[31m Test Files  1 failed | 3 passed (4)\u{1b}[39m\n      Tests  \u{1b}[31m1 failed\u{1b}[39m | 74 passed | 2 skipped (77)",
            (75, 74, 1),
        ),
        (
            "Test Suites: 1 failed, 1 passed, 2 total\nTests:       2 failed, 5 passed, 7 total",
            (7, 5, 2),
        ),
        (
            "ℹ tests 5\nℹ suites 1\nℹ pass 4\nℹ fail 1\nℹ cancelled 0\nℹ skipped 0",
            (5, 4, 1),
        ),
        ("# tests 3\n# pass 3\n# fail 0", (3, 3, 0)),
        ("  5 passing (12ms)\n  1 failing\n", (6, 5, 1)),
        // two packages behind each other, and a Rust one before them
        (
            "test result: ok. 9 passed; 0 failed; 1 ignored\na test:       Tests  5 passed (5)\nb test:       Tests  2 passed (2)",
            (16, 16, 0),
        ),
        ("========= 1 failed, 2 passed in 0.12s =========", (3, 2, 1)),
    ] {
        let exit = i32::from(expected.2 > 0);
        assert_eq!(counts(exit, out), Some(expected), "{out}");
    }
    // words of a linter are not a count
    assert_eq!(counts(0, "found 0 errors"), None);
}

#[test]
fn no_tests_at_all_are_not_a_pass_and_not_a_failure() {
    let dir = project("{}");
    for (exit, out) in [
        (0, "ℹ tests 0\nℹ pass 0\nℹ fail 0"),
        (1, "No test files found, exiting with code 1"),
        (1, "No tests found, exiting with code 1"),
        (1, "npm error Missing script: \"test\""),
    ] {
        let outcome = read(dir.path(), exit, out);
        assert!(
            matches!(
                outcome,
                Outcome::Unmeasured {
                    why: Why::NothingToRun { .. },
                    ..
                }
            ),
            "{out}: {outcome:?}"
        );
    }
    // anything else that fails did fail
    assert!(read(dir.path(), 1, "Cannot find module 'x'").is_red());
}

/// Needs Node, like every project this is about.
#[test]
fn a_real_project_runs_its_tests() {
    let dir = project(r#"{"type": "module", "scripts": {"test": "node --test"}}"#);
    fs::write(
        dir.path().join("sum.test.js"),
        "import test from 'node:test';\nimport assert from 'node:assert';\n\
         test('adds', () => assert.equal(1 + 1, 2));\ntest('fails', () => assert.equal(1, 2));\n",
    )
    .expect("test");
    let workspace = Workspace::open(dir.path()).expect("workspace");
    let result = run(&workspace, "run_tests", "{}");
    if matches!(result.unmeasured, Some(Why::CheckerNotOnHost { .. })) {
        return;
    }
    assert_eq!(result.exit, Some(1), "{}", result.text);
    assert_eq!(
        counted(&read(dir.path(), 1, &result.text)),
        Some((2, 1, 1)),
        "{}",
        result.text
    );
    // one test by its name: npm keeps words for itself that come without `--`
    let one = run(
        &workspace,
        "run_tests",
        r#"{"selector": "--test-name-pattern=adds"}"#,
    );
    assert_eq!(one.exit, Some(0), "{}", one.text);
}

#[test]
fn a_typed_in_line_is_the_check() {
    let dir = tempfile::tempdir().expect("tempdir");
    let line = "echo '3 passed' && exit 0";
    let profile = Toolchain::typed(line).expect("a shell");
    assert_eq!(profile, Toolchain::typed(line).expect("a shell"));
    assert_eq!(profile.spelled(dir.path()), [line]);
    let workspace = Workspace::open(dir.path())
        .expect("workspace")
        .with_toolchain(profile);
    // there is no place in it for a part of the tests
    let result = run(&workspace, "run_tests", r#"{"selector": "one_test"}"#);
    assert_eq!(result.exit, Some(0), "{}", result.text);
    assert!(result.text.contains("3 passed"), "{}", result.text);
    assert!(!result.text.contains("one_test"), "{}", result.text);
}

/// A shell that starts a shell that waits: both have to go, because the folder
/// they stand in is removed next.
#[test]
fn what_a_command_started_ends_with_it() {
    let dir = tempfile::tempdir().expect("tempdir");
    let beat = dir.path().join("beat");
    let line = "(while true; do echo x >> beat; sleep 0.1; done) & wait";
    let profile = Toolchain::typed(line).expect("a shell");
    let spawn = Spawn::new(profile.test[0], dir.path())
        .args(&profile.test[1..])
        .budget(Duration::from_millis(1500));
    let finished = ToolChild::spawn(&spawn).expect("spawn").finish();
    assert!(matches!(finished.unmeasured, Some(Why::Timeout { .. })));
    let size = || fs::metadata(&beat).map_or(0, |m| m.len());
    std::thread::sleep(Duration::from_millis(300));
    let (before, since) = (size(), Instant::now());
    assert!(before > 0, "it never started");
    while since.elapsed() < Duration::from_millis(700) {
        assert_eq!(size(), before, "it is still at work");
        std::thread::sleep(Duration::from_millis(100));
    }
}
