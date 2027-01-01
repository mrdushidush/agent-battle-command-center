//! The repositories that the page can be about, one at a time.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::{env, fs, io};

use abcc_vcs::Repo;
use abcc_web::{Live, Place};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::runner::Runner;
use crate::starter::{self, Kind};
use crate::{AppError, Invocation, cli, home, ops};

/// How many of them are remembered.
const MOST: usize = 12;

pub(crate) struct Projects {
    run: cli::Run,
    /// The home that was asked for, and the repository it was asked for.
    given: Option<(PathBuf, PathBuf)>,
}

#[derive(Default, Serialize, Deserialize)]
struct Known {
    /// The last one first.
    projects: Vec<PathBuf>,
}

impl Projects {
    /// Starts with the repository of `invocation`, or outside of one with the
    /// last that was open.
    pub(crate) fn open(
        invocation: &Invocation,
        run: &cli::Run,
    ) -> Result<(Projects, Place, ops::Ground), AppError> {
        let given = invocation
            .home
            .clone()
            .or_else(|| env::var_os(home::HOME_ENV).map(PathBuf::from));
        let here = invocation.repo.clone().unwrap_or_else(|| ".".into());
        let repo = match Repo::open(&here) {
            Ok(repo) => repo,
            Err(why) => {
                let last = read(&list(given.as_deref())).projects.into_iter();
                let last = last.filter(|_| invocation.repo.is_none());
                match last.map(|p| Repo::open(&p)).find_map(Result::ok) {
                    Some(repo) => repo,
                    None => return Err(why.into()),
                }
            }
        };
        let root = repo.root().to_path_buf();
        let projects = Projects {
            run: run.clone(),
            given: given.map(|home| (home, root.clone())),
        };
        let place = projects.place(&root)?;
        let ground = ops::ground(&projects.invocation(&root))?;
        Ok((projects, place, ground))
    }

    fn invocation(&self, repo: &Path) -> Invocation {
        // One log is about one repository. So a home that was asked for belongs to
        // the first one, and every other gets its own beside it.
        let home = self.given.as_ref().map(|(home, first)| {
            if first == repo {
                return home.clone();
            }
            let own = home::default_root(repo);
            home.with_file_name(own.file_name().unwrap_or_default())
        });
        Invocation {
            repo: Some(repo.to_path_buf()),
            home,
            command: cli::Command::Where,
        }
    }

    fn place(&self, repo: &Path) -> Result<Place, AppError> {
        let invocation = self.invocation(repo);
        let ground = ops::ground(&invocation)?;
        ops::open_log(&ground.home)?;
        let live = Arc::new(Live::default());
        let root = ground.repo.root();
        let place = Place {
            id: format!("{:016x}", home::fingerprint(root)),
            repo: root.file_name().map_or_else(
                || root.display().to_string(),
                |n| n.to_string_lossy().into_owned(),
            ),
            path: shown(root),
            log: ground.home.log(),
            crew: Arc::new(Runner::new(&invocation, &self.run, Arc::clone(&live))?),
            live,
        };
        // Only a convenience: not being able to remember it stops nothing.
        let _ = self.remember(root);
        Ok(place)
    }

    fn file(&self) -> PathBuf {
        list(self.given.as_ref().map(|(home, _)| home.as_path()))
    }

    fn remember(&self, root: &Path) -> io::Result<()> {
        let file = self.file();
        let mut known = read(&file);
        known.projects.retain(|p| p != root);
        known.projects.insert(0, root.to_path_buf());
        known.projects.truncate(MOST);
        if let Some(folder) = file.parent() {
            fs::create_dir_all(folder)?;
        }
        fs::write(file, serde_json::to_string_pretty(&known)?)
    }

    fn overview(&self, at: &Path) -> Value {
        let beside = at.parent().map(Path::to_path_buf);
        let known: Vec<PathBuf> = read(&self.file())
            .projects
            .into_iter()
            .filter(|p| p != at && p.is_dir())
            .collect();
        let mut others: Vec<PathBuf> = beside
            .iter()
            .filter_map(|folder| fs::read_dir(folder).ok())
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|p| p != at && !known.contains(p) && p.join(".git").is_dir())
            .collect();
        others.sort();
        let show =
            |paths: Vec<PathBuf>| -> Vec<String> { paths.iter().map(|p| shown(p)).collect() };
        json!({
            "at": shown(at),
            "known": show(known),
            "beside": show(others),
            "folder": beside.map(|p| shown(&p)),
        })
    }
}

/// git writes paths with `/` everywhere. This is how the system writes them.
fn shown(path: &Path) -> String {
    path.components().collect::<PathBuf>().display().to_string()
}

/// The list of projects, for everything that shares a home.
fn list(given: Option<&Path>) -> PathBuf {
    given.map_or_else(
        || home::shared_root().join("projects.json"),
        |home| home.with_file_name("projects.json"),
    )
}

fn read(file: &Path) -> Known {
    fs::read_to_string(file)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// What nobody looks for a project in: the system's own folders, and those that
/// programs keep their things in.
fn is_hidden(entry: &fs::DirEntry) -> bool {
    let name = entry.file_name();
    let name = name.to_string_lossy();
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN: u32 = 0x2;
        if entry
            .metadata()
            .is_ok_and(|m| m.file_attributes() & HIDDEN != 0)
        {
            return true;
        }
    }
    name.starts_with(['.', '$'])
}

/// Where looking around begins: the drives, or the one root there is.
fn top() -> Value {
    if !cfg!(windows) {
        return json!({ "at": "", "up": null, "folders": [{ "path": "/", "project": false }] });
    }
    let drives = ('A'..='Z').map(|letter| format!("{letter}:\\"));
    let drives = drives.filter(|drive| Path::new(drive).is_dir());
    let folders: Vec<Value> = drives
        .map(|path| json!({ "path": path, "project": false }))
        .collect();
    json!({ "at": "", "up": null, "folders": folders })
}

impl abcc_web::Projects for Projects {
    fn list(&self, at: &str) -> Value {
        self.overview(Path::new(at))
    }

    fn open(&self, path: &str) -> Result<Place, String> {
        let path = Path::new(path.trim().trim_matches('"'));
        if !path.is_absolute() || !path.is_dir() {
            return Err(format!("There is no folder {}.", path.display()));
        }
        let Ok(repo) = Repo::open(path) else {
            return Err(format!(
                "{} is no git repository. Run `git init` in it and commit what is there, or make \
                 a new project.",
                path.display()
            ));
        };
        if repo.head().is_err() {
            return Err(format!(
                "{} has no commit yet, so the crew has nothing to start from.",
                path.display()
            ));
        }
        self.place(repo.root()).map_err(|e| e.to_string())
    }

    fn folders(&self, at: &str) -> Result<Value, String> {
        let at = at.trim().trim_matches('"');
        if at.is_empty() {
            return Ok(top());
        }
        let path = Path::new(at);
        if !path.is_absolute() || !path.is_dir() {
            return Err(format!("There is no folder {at}."));
        }
        let inside = fs::read_dir(path).map_err(|e| format!("{at} can't be opened: {e}"))?;
        let mut all: Vec<PathBuf> = inside
            .flatten()
            .filter(|entry| !is_hidden(entry))
            .map(|entry| entry.path())
            .filter(|path| path.is_dir())
            .collect();
        all.sort_by_key(|path| path.as_os_str().to_string_lossy().to_lowercase());
        let folders: Vec<Value> = all
            .iter()
            .map(|path| json!({ "path": shown(path), "project": path.join(".git").exists() }))
            .collect();
        Ok(json!({
            "at": shown(path),
            "up": path.parent().map_or_else(String::new, shown),
            "folders": folders,
        }))
    }

    fn create(&self, folder: &str, name: &str, kind: &str) -> Result<Place, String> {
        let kind = Kind::parse(kind).ok_or("That kind of project is not known.")?;
        let folder = Path::new(folder.trim().trim_matches('"'));
        if !folder.is_absolute() {
            return Err("Write the whole path of the folder.".to_owned());
        }
        let root = starter::create(folder, name, kind).map_err(|e| e.to_string())?;
        self.open(&root.display().to_string())
    }
}
