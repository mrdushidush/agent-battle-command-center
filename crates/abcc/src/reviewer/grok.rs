//! Grok, through the program that its maker gives to subscribers.
//!
//! ⚠ It is an agent with a shell, and the sign-in on this computer can bring
//! mail, files and other connectors with it. Reading a change needs none of
//! that, so every one of them is shut, in more than one way where there is more
//! than one.

use std::path::{Path, PathBuf};
use std::{env, fs};

use abcc_core::outcome::Why;
use abcc_core::review::Spent;
use abcc_engine::child::{Spawn, ToolChild};
use abcc_engine::control::Watch;
use serde::Deserialize;

use super::{Answer, PATIENCE};

/// Tried on 2027-01-01 with a prompt that asked for a file, a shell command and a
/// connector: none of them worked. ⚠ An empty `--tools` means *all* of them.
const SHUT: &[&str] = &[
    // The one tool that touches nothing, because there has to be one.
    "--tools",
    "TodoWrite",
    "--deny",
    "Read(**)",
    "--deny",
    "Grep(**)",
    "--deny",
    "Bash(*)",
    "--deny",
    "Write(**)",
    "--deny",
    "Edit(**)",
    "--deny",
    "MCPTool",
    "--disallowed-tools",
    "CallMcpTool,GetMcpTools,FetchMcpResource,ListMcpResources",
    // Nobody is there to ask, so what is not allowed does not happen.
    "--permission-mode",
    "dontAsk",
    "--max-turns",
    "1",
    "--no-subagents",
    "--no-memory",
    "--disable-web-search",
    "--no-auto-update",
    "--effort",
    "low",
    "--output-format",
    "json",
];

/// Nothing that belongs to another program on this computer, and no reports.
const QUIET: &[(&str, &str)] = &[
    ("GROK_CLAUDE_SKILLS_ENABLED", "false"),
    ("GROK_CLAUDE_RULES_ENABLED", "false"),
    ("GROK_CLAUDE_AGENTS_ENABLED", "false"),
    ("GROK_CLAUDE_MCPS_ENABLED", "false"),
    ("GROK_CLAUDE_HOOKS_ENABLED", "false"),
    ("GROK_CURSOR_SKILLS_ENABLED", "false"),
    ("GROK_CURSOR_RULES_ENABLED", "false"),
    ("GROK_CURSOR_AGENTS_ENABLED", "false"),
    ("GROK_CURSOR_MCPS_ENABLED", "false"),
    ("GROK_CURSOR_HOOKS_ENABLED", "false"),
    ("GROK_MANAGED_MCPS_ENABLED", "false"),
    ("GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED", "false"),
    ("GROK_TELEMETRY_TRACE_UPLOAD", "false"),
    ("GROK_TELEMETRY_ENABLED", "false"),
    ("GROK_MEMORY", "0"),
    ("GROK_DISABLE_AUTOUPDATER", "1"),
];

fn own_folder() -> Option<PathBuf> {
    let home = ["USERPROFILE", "HOME"].into_iter().find_map(env::var_os)?;
    Some(PathBuf::from(home).join(".grok"))
}

/// Where the program is: on the path, or where its installer puts it.
pub(super) fn program() -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) {
        &["grok.exe", "grok.cmd"]
    } else {
        &["grok"]
    };
    let path = env::var_os("PATH").unwrap_or_default();
    env::split_paths(&path)
        .chain(own_folder().map(|own| own.join("bin")))
        .flat_map(|folder| names.iter().map(move |name| folder.join(name)))
        .find(|program| program.is_file())
}

/// Whether somebody signed in on this computer. Only whether the file is there:
/// what is in it is nobody's business here.
pub(super) fn signed_in() -> bool {
    own_folder().is_some_and(|own| own.join("auth.json").is_file())
}

#[derive(Deserialize)]
struct Said {
    #[serde(default)]
    text: String,
    #[serde(default)]
    is_error: bool,
    usage: Option<Usage>,
}

#[derive(Deserialize)]
struct Usage {
    #[serde(rename = "input_tokens")]
    fresh: Option<u64>,
    /// Read as well, and not in the number above.
    #[serde(rename = "cache_read_input_tokens", default)]
    from_cache: u64,
    #[serde(rename = "cache_creation_input_tokens", default)]
    into_cache: u64,
    #[serde(rename = "output_tokens")]
    wrote: Option<u64>,
}

impl Usage {
    fn read(&self) -> Option<u64> {
        Some(self.fresh? + self.from_cache + self.into_cache)
    }
}

/// # Errors
///
/// Why there is no answer, as a sentence for the page.
pub(super) fn ask(pages: &str, desk: &Path, watch: &Watch) -> Result<Answer, String> {
    let program = program().ok_or("Grok's program is not on this computer.")?;
    let broken = |e: std::io::Error| format!("The pages for Grok could not be written: {e}.");
    super::empty(desk).map_err(broken)?;
    let file = desk.join("pages.txt");
    fs::write(&file, pages).map_err(broken)?;
    // Another folder than the pages are in, and nothing in it.
    let cwd = desk.join("empty");
    fs::create_dir(&cwd).map_err(broken)?;

    let spec = Spawn::new(program, &cwd)
        .args(SHUT)
        .arg("--prompt-file")
        .arg(&file)
        .arg("--cwd")
        .arg(&cwd)
        .budget(PATIENCE)
        .sets(QUIET);
    let ended = ToolChild::spawn(&spec)
        .map_err(|why| format!("Grok could not be started: {why}."))?
        .finish_watching(watch);
    let _ = fs::remove_dir_all(desk);
    match ended.unmeasured {
        None => {}
        Some(Why::Cancelled { .. }) => return Err("You skipped it.".to_owned()),
        Some(Why::Timeout { .. }) => return Err("Grok gave no answer in ten minutes.".to_owned()),
        Some(why) => return Err(format!("Grok broke off: {why}.")),
    }
    let said: Option<Said> = serde_json::from_str(ended.stdout.trim()).ok();
    match said {
        Some(said) if !said.is_error && ended.exit == Some(0) => Ok(Answer {
            text: said.text,
            spent: Spent {
                tokens_in: said.usage.as_ref().and_then(Usage::read),
                tokens_out: said.usage.as_ref().and_then(|u| u.wrote),
                // It comes out of the subscription.
                ..Spent::default()
            },
        }),
        said => {
            let words = said.map(|s| s.text).filter(|t| !t.trim().is_empty());
            let words = words.unwrap_or(ended.stderr);
            let first = words.lines().map(str::trim).find(|l| !l.is_empty());
            let hint = if signed_in() {
                ""
            } else {
                " Nobody is signed in: run `grok login` in a terminal."
            };
            Err(match first {
                Some(line) => format!("Grok did not review it: {line}{hint}"),
                None => format!("Grok did not review it and gave no reason.{hint}"),
            })
        }
    }
}
