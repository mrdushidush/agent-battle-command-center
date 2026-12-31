//! Puts the built web screen into the program.
//!
//! `web/dist/app` is made by `pnpm --filter @abcc/web build` and is not in the
//! repository. Without it the program still builds, so that work on the core
//! needs no Node: the plain event list in `assets/` is then the first page.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::{env, fs, io};

fn main() -> io::Result<()> {
    let here = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("cargo sets it"));
    let dist = here.join("../../web/dist");
    let app = dist.join("app");
    // The folder above, because that one is always there: Cargo takes a path
    // that does not exist for one that changed, on every single build.
    println!("cargo:rerun-if-changed={}", dist.display());
    println!("cargo:rerun-if-changed=build.rs");

    let mut files = Vec::new();
    if app.join("index.html").exists() {
        collect(&app, &app, &mut files)?;
        files.sort();
    }
    let mut code = String::from("pub(crate) static BUILT: &[(&str, &[u8])] = &[\n");
    for (name, path) in files {
        let _ = writeln!(code, "    ({name:?}, include_bytes!({path:?})),");
    }
    code.push_str("];\n");
    let out = PathBuf::from(env::var("OUT_DIR").expect("cargo sets it"));
    fs::write(out.join("built.rs"), code)
}

fn collect(root: &Path, folder: &Path, files: &mut Vec<(String, String)>) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            collect(root, &path, files)?;
        } else if let Ok(inside) = path.strip_prefix(root) {
            let name = format!("/{}", inside.to_string_lossy().replace('\\', "/"));
            files.push((name, path.to_string_lossy().into_owned()));
        }
    }
    Ok(())
}
