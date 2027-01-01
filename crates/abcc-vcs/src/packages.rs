//! The installed packages of a JavaScript project, lent to a worktree.
//!
//! git leaves `node_modules` out of a worktree, and without it no test of such a
//! project starts. Installing it again for every try would take minutes and the
//! network. So each package is linked from the operator's checkout.
//!
//! 🚨 The folder in the worktree is a real one and only what is in it are links.
//! Caches and newly installed packages then stay in the worktree. And the links
//! are taken away before anything else is removed, so that nothing can ever
//! follow one and delete the operator's own packages.
//!
//! Nothing in here ends an attempt: a project whose packages could not be lent
//! has a test run that says what is missing.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::{fs, io};

use crate::run;

const FOLDER: &str = "node_modules";
const MANIFEST: &str = "package.json";

/// Caches. Two tries that share one can read each other's results.
const OWN: [&str; 4] = [".cache", ".vite", ".vite-temp", ".vitest"];

/// Link the packages of every project in `worktree`.
pub(crate) fn lend(checkout: &Path, worktree: &Path) {
    let asked = ["ls-files", "-z", "--", ":(glob)**/package.json"];
    let listed = run(worktree, asked).unwrap_or_default();
    for manifest in listed.split('\0').filter(|l| !l.is_empty()) {
        let project = Path::new(manifest).parent().unwrap_or(Path::new(""));
        let modules = project.join(FOLDER);
        // Only where git looks away. Anything else would be part of the change.
        let mut ignored = modules.clone().into_os_string();
        ignored.push("/");
        let to = worktree.join(&modules);
        if to.exists() || run(worktree, [OsStr::new("check-ignore"), &ignored]).is_err() {
            continue;
        }
        let own = checkout.join(&modules);
        let kept = kept(worktree, project).filter(|kept| changed(kept) > changed(&own));
        for from in kept.iter().chain([&own]) {
            let _ = fill(from, &to, checkout, worktree);
        }
    }
}

/// Take the links away again, and keep what was installed in this worktree: the
/// next task of the same order starts from its `package.json`, and the
/// operator's checkout does not have those packages before they install them.
pub(crate) fn take_back(worktree: &Path) {
    // A worktree has a file here. A folder would be somebody's whole repository.
    if !worktree.join(".git").is_file() {
        return;
    }
    for modules in folders(worktree) {
        if installed(&modules) {
            keep(worktree, &modules);
        }
        // This removes a link and never what it leads to.
        let _ = fs::remove_dir_all(&modules);
    }
}

/// What a snapshot of a worktree leaves out, whatever `.gitignore` says. git
/// follows the links, and when the work changes that file, every package would be
/// part of it. And running a Python test writes a `__pycache__`, which would be
/// part of the work in a project that has no `.gitignore`.
pub(crate) fn not_ours(root: &Path) -> impl Iterator<Item = String> {
    let worktree = root.join(".git").is_file();
    let folders = [FOLDER, "__pycache__"].into_iter();
    folders
        .filter(move |_| worktree)
        .map(|folder| format!(":(exclude,glob)**/{folder}/**"))
}

fn fill(from: &Path, to: &Path, checkout: &Path, worktree: &Path) -> io::Result<()> {
    let entries = fs::read_dir(from)?;
    fs::create_dir_all(to)?;
    for entry in entries.flatten() {
        let (name, path) = (entry.file_name(), entry.path());
        let link = to.join(&name);
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let text = name.to_string_lossy();
        if OWN.contains(&&*text) || (link.exists() && !text.starts_with('@')) {
            continue;
        }
        if kind.is_symlink() {
            let Ok(real) = path.canonicalize() else {
                continue;
            };
            // A package of this repository itself: the worktree has its own, and
            // that is the one that is being worked on.
            let inside = checkout
                .canonicalize()
                .ok()
                .and_then(|c| real.strip_prefix(c).ok().map(Path::to_path_buf))
                .filter(|inside| !inside.iter().any(|part| part == FOLDER));
            let target = inside.map_or(real, |inside| worktree.join(inside));
            let _ = lead(&link, &target);
        } else if kind.is_dir() && text.starts_with('@') {
            fill(&path, &link, checkout, worktree)?;
        } else if kind.is_dir() {
            let _ = lead(&link, &path);
        }
    }
    Ok(())
}

/// A folder that is another one.
fn lead(link: &Path, target: &Path) -> io::Result<()> {
    if !target.is_dir() {
        return Ok(());
    }
    // Windows wants a right for symbolic links that few people have. A junction
    // does the same for a folder without one.
    #[cfg(windows)]
    return {
        let plain = target.to_string_lossy();
        junction::create(plain.trim_start_matches(r"\\?\"), link)
    };
    #[cfg(not(windows))]
    return std::os::unix::fs::symlink(target, link);
}

/// Every `node_modules` in this worktree, without looking into one.
fn folders(root: &Path) -> Vec<PathBuf> {
    let (mut found, mut open) = (Vec::new(), vec![root.to_path_buf()]);
    while let Some(at) = open.pop() {
        for entry in fs::read_dir(at).into_iter().flatten().flatten() {
            if !entry.file_type().is_ok_and(|kind| kind.is_dir()) || entry.file_name() == ".git" {
                continue;
            }
            if entry.file_name() == FOLDER {
                found.push(entry.path());
            } else {
                open.push(entry.path());
            }
        }
    }
    found
}

/// Whether there is a package here that is no link.
fn installed(modules: &Path) -> bool {
    fs::read_dir(modules)
        .into_iter()
        .flatten()
        .flatten()
        .any(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            e.file_type().is_ok_and(|kind| kind.is_dir())
                && !name.starts_with('.')
                && (!name.starts_with('@') || installed(&e.path()))
        })
}

/// Beside the worktrees, in the same place as the project has in the repository.
fn shelf(worktree: &Path, project: &Path) -> PathBuf {
    worktree.with_file_name("packages").join(project)
}

fn keep(worktree: &Path, modules: &Path) {
    let Some(project) = modules.parent() else {
        return;
    };
    let Ok(inside) = project.strip_prefix(worktree) else {
        return;
    };
    let shelf = shelf(worktree, inside);
    let _ = fs::remove_dir_all(shelf.join(FOLDER));
    let _ = fs::create_dir_all(&shelf);
    // The packages first: a manifest without them would promise too much.
    if fs::rename(modules, shelf.join(FOLDER)).is_ok() {
        let _ = fs::copy(project.join(MANIFEST), shelf.join(MANIFEST));
    }
}

/// What was installed for exactly this `package.json`.
fn kept(worktree: &Path, project: &Path) -> Option<PathBuf> {
    let shelf = shelf(worktree, project);
    let wanted = fs::read(worktree.join(project).join(MANIFEST)).ok()?;
    (fs::read(shelf.join(MANIFEST)).ok()? == wanted).then(|| shelf.join(FOLDER))
}

/// When something was last installed there.
fn changed(modules: &Path) -> Option<std::time::SystemTime> {
    fs::metadata(modules).ok()?.modified().ok()
}
