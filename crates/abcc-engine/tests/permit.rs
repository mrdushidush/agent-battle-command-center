//! Which commands run without a question, and what happens to the others.

use std::path::Path;
use std::sync::{Arc, Mutex};

use abcc_engine::control::{ControlPoint, Watch};
use abcc_engine::permit::{self, Answer, Permit, goes_nowhere, is_known, takes_lent_apart};
use abcc_engine::provider::ToolCall;
use abcc_engine::tools::TOOLS;
use abcc_engine::{ToolResult, Tools, Workspace};

fn known(command: &str) -> bool {
    is_known(command, Path::new(r"\\?\D:\work\t1-2"))
}

#[test]
fn reading_building_and_testing_needs_no_question() {
    for command in [
        "ls -la src",
        "cat src/lib.rs | head -20",
        "cargo test",
        "cargo test clamp -- --nocapture 2>&1 | tail -30",
        "cargo fmt --all && cargo clippy --all-targets -- -D warnings",
        "cargo run",
        "cargo run 2>&1",
        "cargo r --release -- 3 six",
        "cd src && ls",
        "cd /d/work/t1-2 && cargo check",
        r#"cd "D:\work\t1-2" && cargo check"#,
        "python -m pytest -q tests/test_a.py",
        "npm test",
        "npm run build",
        "grep -rn 'fn main() {' src",
        "grep -n '/// Clamp' src/lib.rs",
        "grep -rn '//' src",
        "rg '///' src",
        "cargo test -p abcc-core --test permit",
        "cargo check --manifest-path=crates/a/Cargo.toml -q",
        "go test ./... -run TestA -v",
        "ls *.rs .gitignore",
        "sed -n '10,20p' src/lib.rs",
        "find . -name '*.rs'",
        "git status",
        "git diff HEAD",
        "git log --oneline -5",
        "git branch --show-current",
    ] {
        assert!(known(command), "asked about: {command}");
    }
}

/// A link in the project can lead out of it, and the shell follows it.
#[test]
fn a_link_that_leads_out_is_a_question() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (root, outside) = (dir.path().join("work"), dir.path().join("outside"));
    std::fs::create_dir_all(root.join("src/deep")).expect("work");
    std::fs::create_dir_all(&outside).expect("outside");
    std::fs::write(outside.join("secret"), "x").expect("write");
    std::fs::write(root.join("src/lib.rs"), "x").expect("write");
    link(&outside, &root.join("out"));
    link(&outside, &root.join("src").join("deep").join("out"));

    for command in [
        "cat out/secret",
        "ls out",
        "touch out/new.txt",
        "cat out/*",
        "cd out && cat secret",
        "cd src && cat deep/out/secret",
        "cd src && cd deep && cat out/secret",
        "cd nowhere || cd src/deep && cat out/secret",
        "cargo test --manifest-path=out/Cargo.toml",
    ] {
        assert!(
            !is_known(command, &root),
            "ran without a question: {command}"
        );
    }
    let whole = format!("cat '{}'", root.join("src/lib.rs").display());
    for command in [
        "cat src/lib.rs",
        "touch src/new.rs",
        "cd src && cat lib.rs && ls deep",
        "grep -rn out src",
        "cargo test clamp",
        whole.as_str(),
    ] {
        assert!(is_known(command, &root), "asked about: {command}");
    }
}

#[cfg(windows)]
fn link(to: &Path, at: &Path) {
    // A junction, because a symbolic link needs more rights than a test has.
    let made = std::process::Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .args([at, to])
        .output()
        .expect("cmd");
    assert!(made.status.success(), "{made:?}");
}

#[cfg(unix)]
fn link(to: &Path, at: &Path) {
    std::os::unix::fs::symlink(to, at).expect("symlink");
}

#[test]
fn everything_else_is_a_question() {
    for command in [
        "",
        // changes the machine or reaches the network
        "npm install left-pad",
        "cargo install ripgrep",
        "cargo add serde",
        "pip install requests",
        "curl https://example.test",
        "npx something",
        "rm -rf src",
        "python setup.py",
        "bash build.sh",
        "make",
        // changes the repository's history
        "git commit -m x",
        "git push",
        "git branch new",
        "git -C /tmp status",
        "git -c core.pager=x log",
        // outside the workspace
        "cat /etc/passwd",
        "cat ~/.ssh/id_ed25519",
        "cat ../../other/secret",
        r"cat C:\Users\x\secret",
        "ls /d/work/t1-22",
        "cat //server/share/secret",
        "cat ///etc/passwd",
        "cargo run --config net.toml",
        "cargo run -- ../../other/secret",
        "cargo run > notes.txt",
        "cargo run && curl example.test",
        "mkdir ///tmp/out",
        "cd && cat .ssh/id_ed25519",
        "cd - && ls",
        "grep -f../secret x",
        "grep -f/etc/passwd x",
        r"grep -fC:\secret x",
        "grep -e x -f notes.txt //server/share/x",
        // a pattern that the shell turns into `..`
        "cat .*/secret",
        "cat .?/secret",
        "ls .[.]/x",
        "grep --file=/etc/passwd x",
        // a known word in front of something else
        "cargo test; rm -rf .",
        "cargo test && curl example.test",
        "ls | sh",
        "ls & curl example.test",
        "ls\ncurl example.test",
        "echo $(curl example.test)",
        "echo `curl example.test`",
        "echo \"$(curl example.test)\"",
        "echo $HOME",
        "echo x > src/lib.rs",
        "echo x >> src/lib.rs",
        "cat <<EOF",
        "(curl example.test)",
        "echo 'open",
        "FOO=1 cargo test",
        // the flags that turn a reader into a writer or a starter
        "find . -name x -delete",
        "find . -exec rm {} +",
        "sort -o src/lib.rs src/lib.rs",
        "sort -osrc/lib.rs x",
        "uniq a b",
        "rg --pre ./x pattern",
        "sed -i s/a/b/ src/lib.rs",
        "sed -n 'w src/lib.rs' x",
        "sed -n 1p -i src/lib.rs",
        "git diff --output=x",
        "cargo test --config build.rustc-wrapper='x'",
        "cargo +nightly test",
        "go test -exec ./x",
        "go test --exec=./x",
        "go vet -vettool=./x",
        "sort --compress-program=./x a",
        "sort --comp=./x a",
        "git diff --outp=x",
        "git log --ext-diff",
        "node --test --import=data:text/javascript,x",
        "pytest --pastebin=all",
        "mypy --install-types",
        "python -m mypy --install-types",
    ] {
        assert!(!known(command), "ran without a question: {command}");
    }
}

struct Says(Answer, Mutex<Vec<String>>);

impl Permit for Says {
    fn ask(&self, command: &str, _: &Watch) -> Answer {
        self.1.lock().expect("lock").push(command.to_owned());
        self.0
    }
}

fn run(root: &Path, permit: &Arc<Says>, tool: &str, arguments: &str) -> ToolResult {
    let (point, _handle) = ControlPoint::new();
    let spec = TOOLS.iter().find(|t| t.name == tool).expect("tool");
    let call = ToolCall {
        id: "c1".to_owned(),
        tool: tool.to_owned(),
        arguments: arguments.to_owned(),
    };
    Workspace::open(root)
        .expect("open")
        .watching(point.watch())
        .asking(Arc::clone(permit) as Arc<dyn Permit>)
        .run(spec, &call)
}

#[test]
fn a_refused_command_does_not_run_and_the_model_is_told() {
    let dir = tempfile::tempdir().expect("tempdir");
    let command = r#"{"command":"echo x > made.txt"}"#;

    let no = Arc::new(Says(Answer::Refused, Mutex::default()));
    let result = run(dir.path(), &no, "bash", command);
    assert_eq!(*no.1.lock().expect("lock"), ["echo x > made.txt"]);
    assert!(result.text.contains("said no"), "{}", result.text);
    assert_eq!(result.exit, None);
    assert!(!dir.path().join("made.txt").exists());

    let yes = Arc::new(Says(Answer::Allowed, Mutex::default()));
    let result = run(dir.path(), &yes, "bash", command);
    assert_eq!(result.exit, Some(0), "{}", result.text);
    assert!(dir.path().join("made.txt").exists());
}

/// 2027-01-01: after a no to the first of these a model asked for the second one.
#[test]
fn a_part_of_a_refused_command_is_the_same_question_again() {
    let refused = "date +%Y > year.txt && cat year.txt";
    for again in [
        refused,
        "date +%Y > year.txt",
        "date  +%Y > 'year.txt'",
        "ls; date +%Y > year.txt",
    ] {
        assert!(permit::is_again(again, refused), "{again}");
    }
    for other in [
        "date +%Y > other.txt",
        "date +%Y > year.txt && curl example.com",
        "curl example.com",
        "cat ../secret && date +%Y > year.txt",
        "cat /etc/passwd; date +%Y > year.txt",
    ] {
        assert!(!permit::is_again(other, refused), "{other}");
    }
    assert!(permit::is_again("cat ../secret", "cat ../secret"));
    assert!(!permit::is_again("cat ../other", "cat ../secret"));
}

/// The model guesses where the repository is. Nobody has to be asked about a
/// folder that is not there.
#[test]
fn a_command_that_goes_nowhere_is_sent_back_without_a_question() {
    let dir = tempfile::tempdir().expect("tempdir");
    let no = Arc::new(Says(Answer::Refused, Mutex::default()));
    let result = run(
        dir.path(),
        &no,
        "bash",
        r#"{"command":"cd /home/nobody-here/repo && cargo test"}"#,
    );
    assert_eq!(*no.1.lock().expect("lock"), Vec::<String>::new());
    assert!(
        result.text.contains("leave the `cd` out"),
        "{}",
        result.text
    );

    for command in [
        // what comes after these does run
        "cd /home/nobody-here/repo; rm -rf x",
        "cd /home/nobody-here/repo || rm -rf x",
        "rm -rf x && cd /home/nobody-here/repo",
        "cd /tmp/x && rm -rf y",
        "cd x && rm -rf y",
    ] {
        assert_eq!(goes_nowhere(command), None, "{command}");
    }
    let here = format!("cd '{}' && rm -rf x", dir.path().display());
    assert_eq!(goes_nowhere(&here), None);
}

#[test]
fn a_known_command_is_not_asked_about_and_every_tool_that_starts_one_can_ask() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("Cargo.toml"), "").expect("write");
    let no = Arc::new(Says(Answer::Refused, Mutex::default()));

    run(dir.path(), &no, "bash", r#"{"command":"ls"}"#);
    run(dir.path(), &no, "git", r#"{"args":["status"]}"#);
    assert_eq!(*no.1.lock().expect("lock"), Vec::<String>::new());

    run(dir.path(), &no, "git", r#"{"args":["commit","-m","x"]}"#);
    run(
        dir.path(),
        &no,
        "run_tests",
        r#"{"selector":"--config build.rustc-wrapper='x'"}"#,
    );
    assert_eq!(
        *no.1.lock().expect("lock"),
        [
            "git commit -m x",
            "cargo test --config build.rustc-wrapper='x'"
        ]
    );
}

/// The packages of a JavaScript project are borrowed from the operator's checkout,
/// so they lie outside. Looking into them is half of the work on such a project.
#[test]
fn borrowed_packages_are_read_without_a_question_and_never_written() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (root, own) = (
        dir.path().join("work"),
        dir.path().join("own").join("node_modules"),
    );
    for folder in [&root.join("node_modules/.bin"), &own.join("zod")] {
        std::fs::create_dir_all(folder).expect("folder");
    }
    std::fs::write(own.join("zod/index.d.ts"), "types").expect("write");
    std::fs::write(root.join("node_modules/.bin/tsc"), "").expect("write");
    link(&own.join("zod"), &root.join("node_modules").join("zod"));

    let ask = |command: &str| !is_known(command, &root);
    for command in [
        "cat node_modules/zod/index.d.ts | head -40",
        "ls node_modules/zod",
        "cd node_modules/zod && ls && cat index.d.ts",
        "npx tsc --noEmit",
        "npx --no-install tsc -p .",
        "npm run type-check",
    ] {
        assert!(!ask(command), "asked about: {command}");
    }
    for command in [
        "touch node_modules/zod/new",
        "mkdir node_modules/zod/new",
        // these would work in the operator's folder, without naming it
        "cd node_modules/zod && tsc",
        "cd node_modules/zod && ls && vitest run",
        // not installed, so it would come from the network
        "npx vitest run",
        "npx cowsay hi",
        "npm install zod",
    ] {
        assert!(ask(command), "ran without a question: {command}");
    }

    let no = Arc::new(Says(Answer::Refused, Mutex::default()));
    let read = run(
        &root,
        &no,
        "read_file",
        r#"{"path":"node_modules/zod/index.d.ts"}"#,
    );
    assert!(read.text.contains("types"), "{}", read.text);
    let write = r#"{"path":"node_modules/zod/index.d.ts","content":"x"}"#;
    let write = run(&root, &no, "write_file", write);
    assert!(write.text.contains("outside"), "{}", write.text);
    // A slash behind the link, and `rm` goes through it. Nobody is even asked.
    for command in [
        "rm -rf node_modules/zod/",
        "rm -rf node_modules/*/",
        "cd node_modules && rm -rf */",
        "mv node_modules/zod/index.d.ts x",
    ] {
        let line = serde_json::json!({ "command": command }).to_string();
        let gone = run(&root, &no, "bash", &line);
        assert!(gone.text.contains("borrowed"), "{command}: {}", gone.text);
    }
    assert!(no.1.lock().expect("lock").is_empty());
    assert!(!takes_lent_apart("rm -rf node_modules dist"));
    let kept = std::fs::read_to_string(own.join("zod/index.d.ts")).expect("read");
    assert_eq!(kept, "types");
}
