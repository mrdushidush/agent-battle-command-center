//! The key a page needs. It is made once and kept, so that a bookmark goes on
//! working after a restart.

use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::{self, Write as _};
use std::path::Path;

const BYTES: usize = 32;

/// Read the key at `path`, or make one if there is none.
///
/// A file that does not hold a key is replaced: half a key from a full disk
/// would otherwise lock the page out for good.
///
/// # Errors
///
/// Fails if the file cannot be read or written, or if the system has no
/// randomness to give.
pub fn load_or_create(path: &Path) -> io::Result<String> {
    match fs::read_to_string(path) {
        Ok(text) if is_key(text.trim()) => return Ok(text.trim().to_owned()),
        Ok(_) => fs::remove_file(path)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    let key = fresh()?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    options.open(path)?.write_all(key.as_bytes())?;
    Ok(key)
}

fn fresh() -> io::Result<String> {
    let mut bytes = [0u8; BYTES];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    let mut key = String::with_capacity(BYTES * 2);
    for byte in bytes {
        let _ = write!(key, "{byte:02x}");
    }
    Ok(key)
}

fn is_key(text: &str) -> bool {
    text.len() == BYTES * 2 && text.bytes().all(|b| b.is_ascii_hexdigit())
}
