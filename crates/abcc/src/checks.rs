//! How the work in a repository is checked: what the repository says itself, or
//! one line that its operator typed in.

use std::fs;
use std::io::{ErrorKind, Write};

use abcc_engine::workspace::Toolchain;
use serde_json::{Value, json};

use crate::{AppError, Home, Invocation, ops};

const LONGEST: usize = 2_000;

/// The line that the operator typed in, if there is one.
fn line(home: &Home) -> Result<Option<String>, AppError> {
    match fs::read_to_string(home.root().join("checks")) {
        Ok(line) => Ok(Some(line)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Keep a line, or with an empty one go back to what the repository says.
pub(crate) fn keep(home: &Home, line: &str) -> Result<(), AppError> {
    let (file, line) = (home.root().join("checks"), line.trim());
    if line.len() > LONGEST {
        return Err(AppError::Refused(
            "That is too long. Put it into a script in the repository and run that.".to_owned(),
        ));
    }
    if !line.is_empty() {
        shell(line)?;
        return Ok(fs::write(file, line)?);
    }
    match fs::remove_file(file) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

fn shell(line: &str) -> Result<Toolchain, AppError> {
    Toolchain::typed(line).ok_or_else(|| {
        AppError::Refused(
            "A typed-in check needs bash, and there is none here. On Windows it comes with Git."
                .to_owned(),
        )
    })
}

/// What a run uses instead of the repository's own checks, if anything.
pub(crate) fn typed(home: &Home) -> Result<Option<Toolchain>, AppError> {
    line(home)?.map(|line| shell(&line)).transpose()
}

/// For the page: the commands that count, and the line if they come from one.
pub(crate) fn overview(ground: &ops::Ground) -> Result<Value, AppError> {
    let typed = line(&ground.home)?;
    Ok(json!({ "commands": commands(ground)?, "typed": typed }))
}

fn commands(ground: &ops::Ground) -> Result<Vec<String>, AppError> {
    let root = ground.repo.root();
    let used = typed(&ground.home)?.or_else(|| Toolchain::detect(root));
    Ok(used.map_or_else(Vec::new, |t| t.spelled(root)))
}

/// `abcc checks`.
pub(crate) fn run(
    invocation: &Invocation,
    line: Option<&str>,
    out: &mut impl Write,
) -> Result<(), AppError> {
    let ground = ops::ground(invocation)?;
    if let Some(line) = line {
        keep(&ground.home, line)?;
    }
    let commands = commands(&ground)?;
    if commands.is_empty() {
        writeln!(
            out,
            "No checks: this repository has no Cargo.toml, pyproject.toml or package.json.\n\
             `abcc checks \"<command>\"` sets one."
        )?;
    }
    for command in commands {
        writeln!(out, "{command}")?;
    }
    Ok(())
}
