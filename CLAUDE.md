# Agent Battle Command Center: for whoever works on the code

One Rust program with the war room as its web screen. It gives a local model (LM Studio) real work in a git repository, measures the result with the repository's own tests, and lets a person decide.

**All major changes must be documented in `MVP_ASSESSMENT.md`.** The repository is public: no local paths, no keys, no private names in commits.

## Where what is

| | |
|---|---|
| `crates/abcc` | The program: the commands, the runner behind the page, models, reviewers, projects |
| `crates/abcc-core` | Events, states, the rules what may follow what. No I/O |
| `crates/abcc-store` | The event log in SQLite |
| `crates/abcc-vcs` | git: a worktree for each try, checkpoints |
| `crates/abcc-engine` | The conversation with the model: tools, limits, permissions |
| `crates/abcc-gate` | The checks that decide, and QA's report |
| `crates/abcc-drive` | One try from start to end, and the CTO's plan |
| `crates/abcc-fleet` | Which task is next, and what comes back |
| `crates/abcc-web` | The server on 127.0.0.1, and the built page inside the program |
| `crates/abcc-tui` | The log as text in a terminal |
| `web/` | The war room. `web/src/log/` reads the event log, `web/src/war/` draws it, `web/src/ui/` are the panels |
| `docs/` | For the people who use it |

More about the Rust part, and the reasons behind it: `crates/CLAUDE.md`.

## Working on it

```sh
corepack pnpm install            # once
corepack pnpm build              # the page; the program carries it inside, so build it first
cargo build -p abcc

cargo fmt --all
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
corepack pnpm lint               # the types of the page
corepack pnpm test
cargo deny check                 # licences and known holes of what we use
```

While you work on the page: `abcc serve --no-open` in some repository, then `corepack pnpm dev`, and open the address it prints with the `#key=…` of the first one.

Nothing in the tests needs a model or a graphics card.

## Rules that are easy to break

- **The log is the truth.** The page, the replay and the statistics show what the events say and nothing else. The one exception is decoration in a battle: which tank or cannon gets hit in between. Something new on the screen needs an event first, and old logs must stay readable: a new field is optional.
- **Only checks accept work.** What a model says, be it QA or a reviewer, is a report. Don't connect it to a decision.
- **Never more than one loaded model.** Two don't fit on a graphics card, and the whole computer freezes. Load only through `crates/abcc/src/models.rs`, which looks first.
- **Every text on its way to the log goes through the scrubber** (`abcc-core/src/redact.rs`), and is shortened after it, not before.
- **Nothing leaves the computer unasked.** The reviewers are the one exception. They are off until somebody picks one, and each sending is an event.
- **Words on the page are for people who don't program.** Short, plain, no jargon.
