//! Which commands run by themselves, and who is asked about the rest.
//!
//! ⚠ This is not a sandbox, and nothing here should be read as one: a test suite
//! runs whatever the model wrote into it. It is a question at the right moment.
//! Reading, building, testing and starting the project's own program with
//! `cargo run` go ahead; a command that installs something,
//! reaches the network, touches a path outside the workspace, or that this
//! module cannot read with certainty waits for the operator.
//!
//! So [`is_known`] only ever says yes to what it fully understood. Everything
//! else, a typo included, is a question and not a refusal.

use std::path::{Path, PathBuf};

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
    // Every folder a `cd` may have led to by now: after `cd a || cd b` nobody
    // here knows which of them worked.
    let mut stands = vec![root.to_path_buf()];
    // `cd node_modules/zod && ls` looks around in the operator's own packages.
    // With `tsc` in the place of `ls` it works there.
    let only_looks = parts.iter().all(|words| !writes(&words[0]));
    for words in &parts {
        let makes = writes(&words[0]) || (words[0] == "cd" && !only_looks);
        let inside = |w: &String| {
            stays_inside(w, root) && stands.iter().all(|at| no_link_out(w, at, root, makes))
        };
        let known = knows(words) || runs_installed(words, root);
        if !paths(words).all(inside) || !known || stands.len() > 16 {
            return false;
        }
        if words[0] == "cd" {
            let further: Vec<PathBuf> = stands.iter().map(|at| at.join(&words[1])).collect();
            stands.extend(further);
        }
    }
    !parts.is_empty()
}

/// The folder that `command` goes to first, if there is no such folder:
/// `cd /home/user/repo && cargo test`, which a model writes out of habit.
///
/// Nothing behind the `&&` can run then, so there is nothing to ask about.
#[must_use]
pub fn goes_nowhere(command: &str) -> Option<String> {
    let (first, _) = command.split_once("&&")?;
    let [words] = &split(first)?[..] else {
        return None;
    };
    let [cd, folder] = &words[..] else {
        return None;
    };
    let path = plain(folder);
    // These are there for git's bash on Windows, and Rust does not see them.
    let of_the_shell = ["/tmp", "/usr", "/bin", "/etc", "/dev", "/proc", "/mingw64"]
        .iter()
        .any(|own| path.starts_with(own));
    let whole = path.starts_with('/') || path.as_bytes().get(1) == Some(&b':');
    (cd == "cd"
        && whole
        && !of_the_shell
        && !Path::new(&path).exists()
        && !Path::new(folder).exists())
    .then(|| folder.clone())
}

/// Whether `command` has nothing in it that needs a question, but for what was in
/// `refused` already.
///
/// After a no to `date > year.txt && cat year.txt` a model asked for
/// `date > year.txt`, 14 seconds later (2027-01-01).
#[must_use]
pub fn is_again(command: &str, refused: &str) -> bool {
    let open = |line: &str| -> Vec<String> {
        let mut pieces = pieces(line);
        // Nobody knows the workspace here, so a whole path counts as outside.
        let harmless = |words: &Vec<String>| {
            knows(words) && paths(words).all(|w| stays_inside(w, Path::new("?")))
        };
        pieces.retain(|piece| split(piece).is_none_or(|parts| !parts.iter().all(harmless)));
        pieces
    };
    let (now, before) = (open(command), open(refused));
    if now.is_empty() {
        // What was wrong with it can't be seen from here, a link for example.
        return pieces(command) == pieces(refused);
    }
    now.iter().all(|piece| before.contains(piece))
}

/// The commands of a shell line as they stand there, without the spaces and the
/// quotes that make no difference. Only to compare two lines.
fn pieces(line: &str) -> Vec<String> {
    let mut all = Vec::new();
    let mut piece = String::new();
    let mut quote = None;
    for c in line.chars() {
        match (quote, c) {
            (Some(open), c) if c == open => quote = None,
            (None, '\'' | '"') => quote = Some(c),
            (None, ';' | '|' | '\n') => all.push(std::mem::take(&mut piece)),
            // `2>&1` is one word
            (None, '&') if !piece.ends_with('>') => all.push(std::mem::take(&mut piece)),
            (_, c) => piece.push(c),
        }
    }
    all.push(piece);
    all.iter()
        .map(|piece| piece.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|piece| !piece.is_empty())
        .collect()
}

/// Whether `command` removes or moves something inside a `node_modules`.
///
/// The packages in there are links to the operator's own. `rm -rf zod` takes the
/// link away, but `rm -rf zod/` and `rm -rf */` empty the folder behind it, and
/// that is the operator's. Nobody who is asked about such a line sees that in it.
/// The whole folder can go, and npm puts its own copy in the place of a link:
/// both were tried on Windows on 2027-01-01.
#[must_use]
pub fn takes_lent_apart(command: &str) -> bool {
    let inside = |word: &String| {
        let word = word.replace('\\', "/");
        let mut parts = word.split('/').skip_while(|part| *part != "node_modules");
        parts.next().is_some() && parts.any(|part| !part.is_empty())
    };
    let mut there = false;
    split(command).unwrap_or_default().iter().any(|words| {
        let takes = ["rm", "rmdir", "mv", "cp", "rimraf", "truncate", "chmod"];
        if words[0] == "cd" {
            there |= words.iter().any(|w| w.contains("node_modules"));
        }
        takes.contains(&words[0].as_str()) && (there || words[1..].iter().any(inside))
    })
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

/// The words of a command that may name a file: all but the program, and but the
/// text that a search looks for (`grep "/// TODO"`).
fn paths(words: &[String]) -> impl Iterator<Item = &String> {
    let args = &words[1..];
    // With one of these flags the first plain word is a file and not the text.
    let elsewhere = |a: &String| match a.strip_prefix("--") {
        Some(long) => long.starts_with("fi") || long.starts_with("reg"),
        None => a.starts_with('-') && a.contains(['e', 'f']),
    };
    let text = (["grep", "rg"].contains(&words[0].as_str()) && !args.iter().any(elsewhere))
        .then(|| args.iter().position(|a| !a.starts_with('-')))
        .flatten();
    args.iter()
        .enumerate()
        .filter(move |(at, _)| Some(*at) != text)
        .map(|(_, word)| word)
}

/// Whether a word, read as a path, stays in the workspace.
fn stays_inside(word: &str, root: &Path) -> bool {
    // A flag can carry its file behind a `=`, or glued on: `-f../secret`.
    let path = match word.split_once('=') {
        Some((flag, value)) if flag.starts_with('-') => value,
        _ if word.starts_with('-') => {
            return !word.contains(['/', '\\', '~', ':']) && !word.contains("..");
        }
        _ => word,
    }
    .replace('\\', "/");
    // The shell can also make `..` out of `.*`, `.?` and `.[.]`.
    let leaves =
        |part: &str| part == ".." || (part.starts_with('.') && part.contains(['*', '?', '[']));
    if path.split('/').any(leaves) || path.starts_with('~') {
        return false;
    }
    let bytes = path.as_bytes();
    let drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    if !drive && !path.starts_with('/') {
        return true;
    }
    let (path, root) = (plain(&path), plain(&root.to_string_lossy()));
    path == root || path.starts_with(&format!("{root}/"))
}

/// Whether the place this word names, seen from `at`, is really in the
/// workspace: a link in it can lead anywhere. What is not there yet counts as
/// the folder it would be made in.
fn no_link_out(word: &str, at: &Path, root: &Path, writes: bool) -> bool {
    let Ok(root) = root.canonicalize() else {
        return true;
    };
    let path = word.split_once('=').map_or(word, |(_, value)| value);
    // `/d/dev/x` is git's bash; Rust only finds `d:/dev/x`.
    let path = if cfg!(windows) {
        plain(path)
    } else {
        path.to_owned()
    };
    let named = at.join(path);
    named
        .ancestors()
        .find_map(|p| p.canonicalize().ok())
        .is_none_or(|real| real.starts_with(&root) || (!writes && is_lent(&named, &real)))
}

/// Whether this is a package that a worktree borrows from the operator's
/// checkout. The tests run its code, so reading it is no secret.
pub(crate) fn is_lent(named: &Path, real: &Path) -> bool {
    let modules = |path: &Path| path.iter().any(|part| part == "node_modules");
    modules(named) && modules(real)
}

/// The programs on the list that make something.
fn writes(program: &str) -> bool {
    ![
        "cat", "ls", "head", "tail", "wc", "grep", "rg", "find", "sed", "stat", "file", "diff",
        "nl", "cut", "tree", "cd",
    ]
    .contains(&program)
}

/// `npx tsc`: a checker that the project has installed. One that it has not would
/// be fetched from the network first.
fn runs_installed(words: &[String], root: &Path) -> bool {
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let (tool, args) = match &words[..] {
        ["npx", "--no-install" | "--no", tool, args @ ..]
        | ["npx", tool, args @ ..]
        | ["pnpm" | "yarn", "exec", tool, args @ ..] => (*tool, args),
        _ => return false,
    };
    ["tsc", "vitest", "jest", "eslint", "mocha"].contains(&tool)
        && root.join("node_modules/.bin").join(tool).exists()
        && !args.iter().any(|a| a.starts_with("--config") || *a == "-c")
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
    // By its beginning, because many programs take the first letters of a long
    // flag for the whole of it.
    let has = |bad: &[&str]| args.iter().any(|a| bad.iter().any(|b| a.starts_with(b)));
    let first = args.first().copied().unwrap_or_default();
    if args == ["--version"] {
        return [
            "cargo", "rustc", "node", "npm", "pnpm", "yarn", "python", "python3", "py", "git",
        ]
        .contains(&program);
    }
    match program {
        "ls" | "cat" | "head" | "tail" | "wc" | "grep" | "pwd" | "echo" | "true" | "false"
        | "cut" | "diff" | "stat" | "file" | "which" | "dirname" | "basename" | "test" | "tr"
        | "nl" | "printf" | "mkdir" | "touch" | "tsc" | "vitest" | "jest" | "eslint" => true,
        // Alone it goes home, and `cd -` goes wherever it was before.
        "cd" => args.len() == 1 && first != "-",
        // These read too, and have a flag that writes a file or starts a program.
        "sort" | "tree" => !has(&["-o", "--o", "--co"]),
        "uniq" => args.iter().filter(|a| !a.starts_with('-')).count() < 2,
        "rg" => !args.iter().any(|a| {
            ["--pre", "--hostname-bin"].contains(&a.split('=').next().unwrap_or_default())
        }),
        "find" => !has(&["-exec", "-ok", "-delete", "-fprint", "-fls"]),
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
        // `run` starts the same code that `test` runs.
        "cargo" => {
            [
                "build", "b", "check", "c", "test", "t", "clippy", "fmt", "doc", "tree",
                "metadata", "bench", "run", "r",
            ]
            .contains(&first)
                && !has(&["--config", "-Z", "--target-dir", "--open"])
        }
        "python" | "python3" | "py" => {
            first == "-m" && args.len() > 1 && checks(args[1], &args[2..])
        }
        "pytest" | "mypy" => checks(program, args),
        "ruff" => ["check", "format"].contains(&first),
        // A flag here can load code from the command line itself.
        "node" => {
            ["--test", "--check"].contains(&first) && !args[1..].iter().any(|a| a.starts_with('-'))
        }
        "npm" | "pnpm" | "yarn" => {
            let script = if first == "run" {
                args.get(1).copied().unwrap_or_default()
            } else {
                first
            };
            [
                "test",
                "build",
                "lint",
                "typecheck",
                "type-check",
                "check-types",
                "tsc",
                "check",
            ]
            .contains(&script)
        }
        // Too many of its flags start a program, so these are the ones that don't.
        "go" => {
            ["build", "test", "vet"].contains(&first)
                && args[1..].iter().all(|a| {
                    let flag = a.trim_start_matches('-').split('=').next();
                    !a.starts_with('-')
                        || [
                            "v", "run", "race", "count", "cover", "short", "bench", "timeout",
                        ]
                        .contains(&flag.unwrap_or_default())
                })
        }
        "git" => git_reads(first, args),
        _ => false,
    }
}

/// The Python tools that only look at the code, without their flags that send
/// something out or install something.
fn checks(tool: &str, args: &[&str]) -> bool {
    ["pytest", "unittest", "compileall", "py_compile", "mypy"].contains(&tool)
        && !args
            .iter()
            .any(|a| a.starts_with("--pas") || a.starts_with("--ins"))
}

fn git_reads(verb: &str, args: &[&str]) -> bool {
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
    let lists = verb == "branch"
        && args[1..]
            .iter()
            .all(|a| ["-a", "-v", "-vv", "--list", "--show-current"].contains(a));
    // `--output`, `--ext-diff` and `--textconv`, however short.
    let writes_or_starts =
        |a: &&str| ["--ou", "--ex", "--te"].iter().any(|b| a.starts_with(b)) && *a != "--text";
    (reads.contains(&verb) || lists) && !args.iter().any(writes_or_starts)
}
