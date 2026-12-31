The built web screen goes into `app/`, made by `pnpm --filter @abcc/web build`.
`crates/abcc-web/build.rs` puts it into the program. This file keeps the folder
there, so that Cargo notices the first build.
