//! `node_modules` in a worktree: there to run the tests, and never a way to lose
//! the operator's own.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use abcc_vcs::{Repo, Worktree};

struct Ground {
    dir: tempfile::TempDir,
    repo: Repo,
}

fn git(cwd: &Path, args: &[&str]) {
    let who = ["-c", "user.name=x", "-c", "user.email=x@example.com"];
    let out = Command::new("git")
        .current_dir(cwd)
        .args(who)
        .args(args)
        .output()
        .expect("git");
    assert!(out.status.success(), "{args:?}: {out:?}");
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().expect("parent")).expect("folder");
    fs::write(path, text).expect("write");
}

fn link(target: &Path, link: &Path) {
    fs::create_dir_all(link.parent().expect("parent")).expect("folder");
    #[cfg(windows)]
    junction::create(target, link).expect("junction");
    #[cfg(not(windows))]
    std::os::unix::fs::symlink(target, link).expect("link");
}

/// A project with a package, one with a scope, a cache, and a second project of
/// its own that the first one uses, the way npm and pnpm install that.
fn ground(ignored: &str) -> Ground {
    let dir = tempfile::tempdir().expect("tempdir");
    let at = dir.path().join("repo");
    write(&at.join("package.json"), "{}");
    write(&at.join("packages/shared/package.json"), "{}");
    write(&at.join("packages/shared/index.js"), "old");
    write(&at.join(".gitignore"), ignored);
    git(&at, &["init", "-q"]);
    git(&at, &["add", "."]);
    git(&at, &["commit", "-qm", "start"]);
    let modules = at.join("node_modules");
    write(&modules.join("left-pad/index.js"), "pad");
    write(&modules.join("@types/node/index.d.ts"), "types");
    write(&modules.join(".bin/tool"), "tool");
    write(&modules.join(".cache/x"), "x");
    link(&at.join("packages/shared"), &modules.join("@my/shared"));
    write(&at.join("packages/shared/node_modules/inner/a.js"), "a");
    let repo = Repo::open(&at).expect("repo");
    Ground { dir, repo }
}

impl Ground {
    fn own(&self) -> PathBuf {
        self.dir.path().join("repo/node_modules")
    }

    fn open(&self, name: &str) -> Worktree {
        let path = self.dir.path().join("worktrees").join(name);
        let sha = self.repo.head().expect("head");
        self.repo.open_worktree(&path, &sha).expect("worktree")
    }

    fn untouched(&self) {
        let own = self.own();
        for (file, text) in [
            ("left-pad/index.js", "pad"),
            ("@types/node/index.d.ts", "types"),
            (".bin/tool", "tool"),
            ("@my/shared/index.js", "old"),
            ("../packages/shared/node_modules/inner/a.js", "a"),
        ] {
            assert_eq!(fs::read_to_string(own.join(file)).expect(file), text);
        }
    }
}

fn read(path: PathBuf) -> Option<String> {
    fs::read_to_string(path).ok()
}

#[test]
fn a_worktree_has_the_packages_and_gives_them_back_whole() {
    let ground = ground("node_modules/\n");
    let worktree = ground.open("t1");
    let at = worktree.path().to_path_buf();
    let modules = at.join("node_modules");
    assert_eq!(
        read(modules.join("left-pad/index.js")).as_deref(),
        Some("pad")
    );
    assert!(modules.join("@types/node/index.d.ts").exists());
    assert!(modules.join(".bin/tool").exists());
    assert!(!modules.join(".cache").exists(), "a cache is not lent");
    assert!(at.join("packages/shared/node_modules/inner/a.js").exists());

    // The package of the repository itself is the one in the worktree.
    fs::write(at.join("packages/shared/index.js"), "new").expect("write");
    let shared = modules.join("@my/shared/index.js");
    assert_eq!(read(shared).as_deref(), Some("new"));
    // And nothing of all this is a change.
    let status = Command::new("git")
        .current_dir(&at)
        .args(["status", "--porcelain"])
        .output()
        .expect("git");
    assert_eq!(
        String::from_utf8_lossy(&status.stdout).trim(),
        "M packages/shared/index.js"
    );

    worktree.close().expect("close");
    assert!(!at.exists());
    ground.untouched();
    assert!(
        !at.with_file_name("packages").exists(),
        "nothing was installed"
    );
}

#[test]
fn what_was_installed_in_a_worktree_is_there_for_the_next_one_that_wants_it() {
    let ground = ground("node_modules/\n");
    let worktree = ground.open("t1");
    let at = worktree.path().to_path_buf();
    let wants = r#"{"dependencies": {"zod": "4"}}"#;
    write(&at.join("package.json"), wants);
    write(&at.join("node_modules/zod/index.js"), "zod");
    worktree.close().expect("close");
    ground.untouched();

    // From the same commit as before: this one does not ask for it.
    let worktree = ground.open("t2");
    assert!(!worktree.path().join("node_modules/zod").exists());
    worktree.close().expect("close");

    // The next task starts from the work that asks for it.
    let repo = ground.dir.path().join("repo");
    write(&repo.join("package.json"), wants);
    git(&repo, &["commit", "-qam", "zod"]);
    let worktree = ground.open("t3");
    let modules = worktree.path().join("node_modules");
    assert_eq!(read(modules.join("zod/index.js")).as_deref(), Some("zod"));
    assert_eq!(
        read(modules.join("left-pad/index.js")).as_deref(),
        Some("pad")
    );
    worktree.close().expect("close");
    ground.untouched();
}

#[test]
fn packages_that_git_would_see_are_not_lent() {
    let ground = ground("other\n");
    let worktree = ground.open("t1");
    assert!(!worktree.path().join("node_modules").exists());
    worktree.close().expect("close");
    ground.untouched();
}

/// Going back takes away what the work added and what a program wrote meanwhile.
/// It must not follow a link to the operator's packages, even when the work says
/// that git should look at them.
#[test]
fn going_back_takes_the_work_away_and_leaves_the_packages_alone() {
    let ground = ground("node_modules/\ntarget/\n");
    let worktree = ground.open("t1");
    let at = worktree.path();
    write(&at.join(".gitignore"), "probe.txt\ntarget/\n");
    write(&at.join("new/file.js"), "new");
    write(&at.join("probe.txt"), "left by a check");
    write(&at.join("target/built"), "slow to build");
    fs::write(at.join("packages/shared/index.js"), "new").expect("write");

    worktree.back_to(worktree.sha()).expect("back");

    let index = read(at.join("packages/shared/index.js"));
    assert_eq!(index.as_deref(), Some("old"));
    assert!(!at.join("new").exists() && !at.join("probe.txt").exists());
    assert!(at.join("target/built").exists(), "ignored before and after");
    assert!(
        at.join("node_modules/left-pad/index.js").exists(),
        "lent again"
    );
    ground.untouched();
    worktree.close().expect("close");
    ground.untouched();
}

#[test]
fn what_is_lent_or_left_by_python_is_never_part_of_the_work() {
    let ground = ground("node_modules/\n");
    let worktree = ground.open("t1");
    write(&worktree.path().join(".gitignore"), "other\n");
    write(&worktree.path().join("new.js"), "new");
    write(&worktree.path().join("jobs/__pycache__/a.pyc"), "x");
    let inner = Repo::open(worktree.path()).expect("repo");
    let sha = inner.checkpoint("refs/abcc/checkpoints/t/1", "after");
    let sha = sha.expect("a snapshot");
    let changed = inner.changed_between(worktree.sha(), &sha).expect("diff");
    let changed: Vec<_> = changed.iter().map(|c| c.path.as_str()).collect();
    assert_eq!(changed, [".gitignore", "new.js"]);
    worktree.close().expect("close");
    ground.untouched();
}
