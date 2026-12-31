//! One run at a time over one repository.
//!
//! Every run starts by reading the log and closing what an earlier program left
//! open. A second run would do that to the attempt the first one is working on.

use std::fs::{File, OpenOptions, TryLockError};

use crate::AppError;
use crate::home::Home;

/// Held for the length of a run. The system lets go of it when the program
/// ends, however it ends, so there is nothing to clean up after a crash.
pub(crate) struct FleetLock {
    _file: File,
}

impl FleetLock {
    pub(crate) fn take(home: &Home) -> Result<FleetLock, AppError> {
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(home.root().join("fleet.lock"))?;
        match file.try_lock() {
            Ok(()) => Ok(FleetLock { _file: file }),
            Err(TryLockError::WouldBlock) => Err(AppError::Refused(
                "Another run is already working on this repository, in a terminal or on the \
                 web page. Wait until it is done, or stop it there."
                    .to_owned(),
            )),
            Err(TryLockError::Error(e)) => Err(e.into()),
        }
    }
}
