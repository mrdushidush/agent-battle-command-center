//! One run at a time over one repository, and one over one model server.
//!
//! Every run starts by reading the log and closing what an earlier program left
//! open. A second run would do that to the attempt the first one is working on.
//! And a model server does one job at a time: a run in another repository would
//! wait behind this one until it looks like a hang, or lose its model to the
//! page that loads another.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::path::Path;

use crate::home::{self, Home};
use crate::{AppError, confirm, ops};

/// Held for the length of a run, or while a model is loaded. The system lets go
/// of it when the program ends, however it ends, so there is nothing to clean up
/// after a crash.
pub(crate) struct FleetLock {
    _repository: File,
    _server: File,
}

impl FleetLock {
    /// `base` is the `--url` of the command, if it has one.
    pub(crate) fn take(home: &Home, base: Option<&str>) -> Result<FleetLock, AppError> {
        let repository = lock(
            &home.root().join("fleet.lock"),
            "Another run is already working on this repository, in a terminal or on the web \
             page. Wait until it is done, or stop it there.",
        )?;
        let server = confirm::root(&ops::base_url(base)).replace("localhost", "127.0.0.1");
        let name = format!("server-{:016x}.lock", home::fingerprint(Path::new(&server)));
        // Not beside the settings: the tests start a server each.
        let folder = std::env::temp_dir().join("abcc");
        fs::create_dir_all(&folder)?;
        Ok(FleetLock {
            _repository: repository,
            _server: lock(
                &folder.join(name),
                "ABCC is already at work with this model in another repository, and a model does \
                 one job at a time. Wait until that is done, or stop it there.",
            )?,
        })
    }
}

fn lock(path: &Path, taken: &str) -> Result<File, AppError> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(TryLockError::WouldBlock) => Err(AppError::Refused(taken.to_owned())),
        Err(TryLockError::Error(e)) => Err(e.into()),
    }
}
