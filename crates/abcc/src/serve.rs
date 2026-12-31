//! `abcc serve`: the web screen, over the log of one repository.
//!
//! It reads the same log every other verb writes, through its own connections,
//! so a run started in another terminal shows up on the page as it happens. A run
//! started on the page is flown by this process: see [`crate::runner`].

use std::io::{ErrorKind, Write};
use std::process::{Command, Stdio};
use std::sync::Arc;

use abcc_web::{Config, Live, bind, key, link};

use crate::runner::Runner;
use crate::{AppError, Invocation, VERSION, cli, ops};

/// Serve until the process is stopped.
///
/// # Errors
///
/// Fails if the repository or the log will not open, or the port is taken.
pub fn serve(
    invocation: &Invocation,
    port: u16,
    open: bool,
    run: &cli::Run,
    out: &mut impl Write,
) -> Result<(), AppError> {
    let ground = ops::ground(invocation)?;
    // Opened once before the port is taken: a log that will not open is an
    // answer for the terminal and not for a page.
    ops::open_log(&ground.home)?;
    let key = key::load_or_create(&ground.home.root().join("web.key"))?;
    let listener = bind(port).map_err(|e| match e.kind() {
        ErrorKind::AddrInUse => AppError::Refused(format!(
            "port {port} is in use. If `abcc serve` is already running, use its page; \
             otherwise pick another with --port."
        )),
        _ => AppError::Io(e),
    })?;
    let link = link(listener.local_addr()?.port(), &key);
    let repo = ground.repo.root();
    writeln!(
        out,
        "serving {}\n\n  {link}\n\n\
         The link holds a key: whoever has it can use this page from this computer.\n\
         Ctrl+C stops the page and the run it started. Runs in other terminals go on.",
        repo.display()
    )?;
    out.flush()?;
    if open && !open_browser(&link) {
        writeln!(
            out,
            "\nNo browser could be started. Open the link yourself."
        )?;
        out.flush()?;
    }
    let live = Arc::new(Live::default());
    let config = Config {
        crew: Arc::new(Runner::new(invocation, run, Arc::clone(&live))?),
        live,
        log: ground.home.log(),
        repo: repo.file_name().map_or_else(
            || repo.display().to_string(),
            |n| n.to_string_lossy().into_owned(),
        ),
        version: VERSION.to_owned(),
        key,
    };
    abcc_web::serve(listener, config)?;
    Ok(())
}

/// Hand the link to whatever this system opens links with.
fn open_browser(link: &str) -> bool {
    let (program, before): (&str, &[&str]) = if cfg!(windows) {
        ("rundll32", &["url.dll,FileProtocolHandler"])
    } else if cfg!(target_os = "macos") {
        ("open", &[])
    } else {
        ("xdg-open", &[])
    };
    Command::new(program)
        .args(before)
        .arg(link)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .is_ok()
}
