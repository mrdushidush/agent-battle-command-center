//! A new project: a folder with one small thing in it and a test that passes, so
//! that the first order already has something to be checked by.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Rust,
    Python,
    JavaScript,
    TypeScript,
    /// A page for the browser, with its logic where a test can reach it.
    Page,
}

impl Kind {
    pub const WORDS: &'static str = "rust, python, js, ts or page";

    #[must_use]
    pub fn parse(word: &str) -> Option<Kind> {
        Some(match word {
            "rust" => Kind::Rust,
            "python" => Kind::Python,
            "js" => Kind::JavaScript,
            "ts" => Kind::TypeScript,
            "page" => Kind::Page,
            _ => return None,
        })
    }

    /// The files, with `NAME` where the project's name belongs.
    fn files(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Kind::Rust => &[
                (".gitignore", include_str!("../starters/rust/gitignore.txt")),
                ("Cargo.toml", include_str!("../starters/rust/Cargo.txt")),
                ("src/main.rs", include_str!("../starters/rust/src/main.rs")),
            ],
            Kind::Python => &[
                (
                    ".gitignore",
                    include_str!("../starters/python/gitignore.txt"),
                ),
                (
                    "pyproject.toml",
                    include_str!("../starters/python/pyproject.toml"),
                ),
                ("app.py", include_str!("../starters/python/app.py")),
                (
                    "tests/test_app.py",
                    include_str!("../starters/python/tests/test_app.py"),
                ),
            ],
            Kind::JavaScript => &[
                (
                    ".gitignore",
                    include_str!("../starters/javascript/gitignore.txt"),
                ),
                (
                    "package.json",
                    include_str!("../starters/javascript/package.json"),
                ),
                (
                    "src/greeting.js",
                    include_str!("../starters/javascript/src/greeting.js"),
                ),
                (
                    "src/main.js",
                    include_str!("../starters/javascript/src/main.js"),
                ),
                (
                    "test/greeting.test.js",
                    include_str!("../starters/javascript/test/greeting.test.js"),
                ),
            ],
            Kind::TypeScript => &[
                (
                    ".gitignore",
                    include_str!("../starters/typescript/gitignore.txt"),
                ),
                (
                    "package.json",
                    include_str!("../starters/typescript/package.json"),
                ),
                (
                    "tsconfig.json",
                    include_str!("../starters/typescript/tsconfig.json"),
                ),
                (
                    "src/greeting.ts",
                    include_str!("../starters/typescript/src/greeting.ts"),
                ),
                (
                    "src/main.ts",
                    include_str!("../starters/typescript/src/main.ts"),
                ),
                (
                    "test/greeting.test.ts",
                    include_str!("../starters/typescript/test/greeting.test.ts"),
                ),
            ],
            Kind::Page => &[
                (".gitignore", include_str!("../starters/page/gitignore.txt")),
                (
                    "package.json",
                    include_str!("../starters/page/package.json"),
                ),
                ("index.html", include_str!("../starters/page/index.html")),
                ("style.css", include_str!("../starters/page/style.css")),
                (
                    "src/greeting.js",
                    include_str!("../starters/page/src/greeting.js"),
                ),
                ("src/main.js", include_str!("../starters/page/src/main.js")),
                (
                    "test/greeting.test.js",
                    include_str!("../starters/page/test/greeting.test.js"),
                ),
            ],
        }
    }

    /// The program that has to be there, and where it comes from.
    const fn needs(self) -> (&'static [&'static str], &'static str) {
        match self {
            Kind::Rust => (&["cargo", "--version"], "Rust, from https://rustup.rs"),
            Kind::Python => (
                &["python", "-m", "pytest", "--version"],
                "Python with pytest: `python -m pip install pytest`",
            ),
            Kind::JavaScript | Kind::TypeScript | Kind::Page => {
                (&["node", "--version"], "Node.js, from https://nodejs.org")
            }
        }
    }
}

/// Make the project `name` in the folder `parent`, with its first commit.
///
/// # Errors
///
/// [`AppError::Refused`] with a sentence for the operator. Nothing that was there
/// before is ever changed.
pub fn create(parent: &Path, name: &str, kind: Kind) -> Result<PathBuf, AppError> {
    let name = name.trim();
    let fits = |c: char| c.is_ascii_alphanumeric() || "-_".contains(c);
    if name.is_empty()
        || name.len() > 64
        || !name.chars().all(fits)
        || !name.starts_with(|c: char| c.is_ascii_alphabetic())
    {
        return Err(AppError::Refused(
            "The name of a project is made of letters, digits, - and _, and begins with a letter."
                .to_owned(),
        ));
    }
    if !parent.is_dir() {
        return Err(AppError::Refused(format!(
            "There is no folder {}.",
            parent.display()
        )));
    }
    let (probe, from) = kind.needs();
    if !works(probe, parent) {
        return Err(AppError::Refused(format!("This needs {from}.")));
    }
    let root = parent.join(name);
    match fs::create_dir(&root) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {
            return Err(AppError::Refused(format!(
                "{} is there already. Take another name, or open it.",
                root.display()
            )));
        }
        Err(e) => return Err(e.into()),
    }
    if let Err(e) = fill(&root, name, kind) {
        // It was made a moment ago, by this function.
        let _ = fs::remove_dir_all(&root);
        return Err(e);
    }
    Ok(root)
}

fn fill(root: &Path, name: &str, kind: Kind) -> Result<(), AppError> {
    for (file, text) in kind.files() {
        let path = root.join(file);
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder)?;
        }
        // git may have given this program its own files with Windows line ends
        let text = text.replace('\r', "");
        fs::write(path, text.replace("NAME", &name.to_lowercase()))?;
    }
    if kind == Kind::TypeScript {
        let packages = ["npm", "install", "-D", "--no-fund", "--no-audit"];
        let compiler = ["typescript", "@types/node"];
        run(&[&packages[..], &compiler].concat(), root)?;
    }
    for command in [
        &["git", "init", "-q", "-b", "main"][..],
        &["git", "add", "-A"],
        &["git", "commit", "-q", "-m", "Start"],
    ] {
        run(command, root)?;
    }
    Ok(())
}

fn works(command: &[&str], at: &Path) -> bool {
    run(command, at).is_ok()
}

fn run(command: &[&str], at: &Path) -> Result<(), AppError> {
    // On Windows npm is a script with another ending.
    let program = match command[0] {
        "npm" if cfg!(windows) => "npm.cmd",
        program => program,
    };
    let out = Command::new(program)
        .args(&command[1..])
        .current_dir(at)
        .stdin(Stdio::null())
        .output()?;
    if out.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&out.stderr);
    Err(AppError::Refused(format!(
        "`{}` failed: {}",
        command.join(" "),
        said.trim()
    )))
}
