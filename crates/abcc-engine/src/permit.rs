//! Which commands run by themselves, and who is asked about the rest.
//!
//! ⚠ This is not a sandbox, and nothing here should be read as one: a test suite
//! runs whatever the model wrote into it. It is a question at the right moment.
//! Reading, building and testing go ahead; a command that installs something,
//! reaches the network, touches a path outside the workspace, or that this
//! module cannot read with certainty waits for the operator.
//!
//! So [`is_known`] only ever says yes to what it fully understood. Everything
//! else, a typo included, is a question and not a refusal.

use std::path::Path;

use crate::control::Watch;

/// What the operator said about one command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Allowed,
    Refused,
    /// Nobody answered, because the attempt itself was stopped meanwhile.
    Stopped,
}

/// Somebody who can be asked. Blocks until there is an answer or `watch` says
/// that an urgent verb has arrived.
pub trait Permit: Send + Sync {
    fn ask(&self, command: &str, watch: &Watch) -> Answer;
}

/// Whether `command` only does things that need no question: it reads, builds,
/// checks or tests, inside `root`.
#[must_use]
pub fn is_known(command: &str, root: &Path) -> bool {
    let Some(parts) = split(command) else {
        return false;
    };
    !parts.is_empty()
        && parts
            .iter()
            .all(|words| words.iter().all(|w| stays_inside(w, root)) && knows(words))
}

/// The simple commands of a shell line, each as its words, or `None` for
/// anything this does not read with certainty: substitutions, variables,
/// redirections to files, groups, background jobs, an open quote.
fn split(line: &str) -> Option<Vec<Vec<String>>> {
    let line = line
        .replace("2>&1", " ")
        .replace("2>/dev/null", " ")
        .replace("2> /dev/null", " ");
    let mut parts = Vec::new();
    let mut words: Vec<String> = Vec::new();
    let mut word: Option<String> = None;
    let mut chars = line.trim().chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                let held = word.get_or_insert_default();
                loop {
                    match chars.next()? {
                        '\'' => break,
                        c => held.push(c),
                    }
                }
            }
            '"' => {
                let held = word.get_or_insert_default();
                loop {
                    match chars.next()? {
                        '"' => break,
                        '$' | '`' => return None,
                        '\\' => match chars.next()? {
                            c @ ('"' | '\\') => held.push(c),
                            c => held.extend(['\\', c]),
                        },
                        c => held.push(c),
                    }
                }
            }
            '$' | '`' | '>' | '<' | '(' | ')' | '{' | '}' | '\\' | '#' | '!' => return None,
            ' ' | '\t' | '\r' => words.extend(word.take()),
            '&' | '|' | ';' | '\n' => {
                if c == '&' && chars.next() != Some('&') {
                    return None;
                }
                if c == '|' && chars.peek() == Some(&'|') {
                    chars.next();
                }
                words.extend(word.take());
                if words.is_empty() {
                    return None;
                }
                parts.push(std::mem::take(&mut words));
            }
            c => word.get_or_insert_default().push(c),
        }
    }
    words.extend(word);
    if !words.is_empty() {
        parts.push(words);
    }
    Some(parts)
}

/// Whether a word, read as a path, stays in the workspace. A flag's value counts
/// too: `--file=/etc/passwd`.
fn stays_inside(word: &str, root: &Path) -> bool {
    let path = match word.split_once('=') {
        Some((flag, value)) if flag.starts_with('-') => value,
        _ => word,
    }
    .replace('\\', "/");
    if path.split('/').any(|part| part == "..") || path.starts_with('~') {
        return false;
    }
    // A comment that is searched for (`grep "/// TODO"`), and no place on a disk.
    if matches!(path.strip_prefix("//"), Some(rest) if rest.is_empty() || rest.starts_with(['/', ' ', '!']))
    {
        return true;
    }
    let bytes = path.as_bytes();
    let drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    if !drive && !path.starts_with('/') {
        return true;
    }
    let (path, root) = (plain(&path), plain(&root.to_string_lossy()));
    path == root || path.starts_with(&format!("{root}/"))
}

/// One spelling for a path that Windows, git's bash and Rust each write in their
/// own way: `\\?\D:\dev\x`, `/d/dev/x` and `D:/dev/x` are the same folder.
fn plain(path: &str) -> String {
    let path = path.replace('\\', "/").to_lowercase();
    let path = path.trim_start_matches("//?/").trim_end_matches('/');
    let bytes = path.as_bytes();
    if bytes.len() >= 2
        && bytes[0] == b'/'
        && bytes[1].is_ascii_alphabetic()
        && bytes.get(2).is_none_or(|c| *c == b'/')
    {
        return format!("{}:{}", char::from(bytes[1]), &path[2..]);
    }
    path.to_owned()
}

/// One simple command.
fn knows(words: &[String]) -> bool {
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let (program, args) = (words[0], &words[1..]);
    let has = |bad: &[&str]| {
        args.iter().any(|a| {
            bad.iter()
                .any(|b| a == b || a.starts_with(&format!("{b}=")))
        })
    };
    let first = args.first().copied().unwrap_or_default();
    match program {
        "ls" | "cat" | "head" | "tail" | "wc" | "grep" | "pwd" | "echo" | "true" | "false"
        | "cut" | "diff" | "stat" | "file" | "which" | "dirname" | "basename" | "test" | "cd"
        | "tr" | "nl" | "printf" | "mkdir" | "touch" | "pytest" | "mypy" | "tsc" | "vitest"
        | "jest" | "eslint" => true,
        // These read too, and have a flag that writes a file or starts a program.
        "sort" | "tree" | "uniq" => {
            !args
                .iter()
                .any(|a| a.starts_with("-o") || a.starts_with("--o"))
                && (program != "uniq" || args.iter().filter(|a| !a.starts_with('-')).count() < 2)
        }
        "rg" => !has(&["--pre", "--hostname-bin"]),
        "find" => !args.iter().any(|a| {
            ["-exec", "-ok", "-delete", "-fprint", "-fls"]
                .iter()
                .any(|bad| a.starts_with(bad))
        }),
        // Printing lines. A sed script can also write files and run programs.
        "sed" => {
            args.len() >= 2
                && first == "-n"
                && args[1].ends_with('p')
                && args[1]
                    .chars()
                    .all(|c| c.is_ascii_digit() || ",$p".contains(c))
                && !args[2..].iter().any(|a| a.starts_with('-'))
        }
        "cargo" => {
            [
                "build", "b", "check", "c", "test", "t", "clippy", "fmt", "doc", "tree",
                "metadata", "bench", "run", "r",
            ]
            .contains(&first)
                && !has(&[
                    "--config",
                    "-Z",
                    "--target-dir",
                    "--manifest-path",
                    "--open",
                ])
        }
        "rustc" | "node" | "npm" | "java" | "go"
            if args == ["--version"] || args == ["version"] =>
        {
            true
        }
        "python" | "python3" | "py" => {
            args == ["--version"]
                || (first == "-m"
                    && ["pytest", "unittest", "compileall", "py_compile", "mypy"]
                        .contains(&args.get(1).copied().unwrap_or_default()))
        }
        "ruff" => ["check", "format"].contains(&first),
        "node" => ["--test", "--check"].contains(&first),
        "npm" | "pnpm" | "yarn" => {
            let script = if first == "run" {
                args.get(1).copied()
            } else {
                Some(first)
            };
            ["test", "build", "lint", "typecheck", "check"].contains(&script.unwrap_or_default())
        }
        "go" => ["build", "test", "vet"].contains(&first) && !has(&["-exec", "-toolexec", "-o"]),
        "git" => {
            let reads = [
                "status",
                "diff",
                "log",
                "show",
                "blame",
                "ls-files",
                "rev-parse",
                "describe",
                "shortlog",
                "add",
            ];
            let lists = first == "branch"
                && args[1..]
                    .iter()
                    .all(|a| ["-a", "-v", "-vv", "--list", "--show-current"].contains(a));
            (reads.contains(&first) || lists) && !has(&["--output", "--ext-diff", "--textconv"])
        }
        _ => false,
    }
}
