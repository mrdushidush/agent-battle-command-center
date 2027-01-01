//! New projects: whatever kind it is, its own test passes before the first order.

use std::path::Path;
use std::process::Command;

use abcc::AppError;
use abcc::starter::{Kind, create};
use abcc_engine::workspace::Toolchain;
use abcc_gate::Gate;
use abcc_vcs::Repo;

/// `None` if what it needs is not on this computer.
fn made(kind: Kind) -> Option<tempfile::TempDir> {
    let dir = tempfile::tempdir().expect("tempdir");
    match create(dir.path(), "My-Thing_2", kind) {
        Ok(root) => assert_eq!(root, dir.path().join("My-Thing_2")),
        Err(AppError::Refused(why)) if why.starts_with("This needs") => return None,
        Err(e) => panic!("{kind:?}: {e}"),
    }
    Some(dir)
}

fn git(root: &Path, args: &[&str]) -> String {
    let who = ["-c", "user.name=x", "-c", "user.email=x@example.com"];
    let out = Command::new("git")
        .current_dir(root)
        .args(who)
        .args(args)
        .output();
    String::from_utf8_lossy(&out.expect("git").stdout)
        .trim()
        .to_owned()
}

fn passes(kind: Kind, commands: &[&str]) {
    let Some(dir) = made(kind) else {
        return;
    };
    let root = dir.path().join("My-Thing_2");
    assert_eq!(git(&root, &["status", "--porcelain"]), "");
    assert_eq!(git(&root, &["log", "--format=%s"]), "Start");
    let profile = Toolchain::detect(&root).expect("a profile");
    assert_eq!(profile.spelled(&root), commands);

    // What the crew's first change will go through.
    let repo = Repo::open(&root).expect("repo");
    let before = repo.head().expect("head");
    std::fs::write(root.join("notes.txt"), "x").expect("write");
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "more"]);
    let measured = Gate::open(&repo, &root).measure(&before, &repo.head().expect("head"));
    assert!(measured.accepts(), "{kind:?}: {measured:#?}");
}

#[test]
fn a_new_rust_project_passes() {
    passes(Kind::Rust, &["cargo test"]);
}

#[test]
fn a_new_python_project_passes() {
    passes(Kind::Python, &["python -m pytest -q"]);
}

#[test]
fn a_new_javascript_project_passes() {
    passes(Kind::JavaScript, &["npm test"]);
}

#[test]
fn a_new_page_passes() {
    passes(Kind::Page, &["npm test"]);
}

#[test]
#[ignore = "fetches the compiler from npm"]
fn a_new_typescript_project_passes() {
    passes(Kind::TypeScript, &["npm test", "npm run typecheck"]);
}

#[test]
fn nothing_that_is_there_is_touched() {
    let dir = tempfile::tempdir().expect("tempdir");
    let taken = dir.path().join("taken");
    std::fs::create_dir(&taken).expect("folder");
    std::fs::write(taken.join("mine"), "x").expect("write");
    for name in ["taken", "", "a b", "../up", "-x", "2nd", "a/b"] {
        let refused = create(dir.path(), name, Kind::JavaScript);
        assert!(matches!(refused, Err(AppError::Refused(_))), "{name}");
    }
    let left: Vec<_> = std::fs::read_dir(dir.path()).expect("read").collect();
    assert_eq!(left.len(), 1);
    assert!(taken.join("mine").exists());
    let nowhere = create(&dir.path().join("nowhere"), "x", Kind::JavaScript);
    assert!(matches!(nowhere, Err(AppError::Refused(_))));
}
