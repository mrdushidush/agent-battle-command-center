# Agent Battle Command Center

**Give an order in your own words. A crew of AI agents on your own computer plans it, writes it and tests it, and you watch the battle. Nothing reaches your branch before you have read it and said yes.**

![The war room: a battlefield on a large table, with an enemy fortress for every order. Tanks fire while the code is being written, and the code runs across the wall screen](docs/images/war-room.jpg)

Every order is an attack on one enemy fortress, and every one looks different: outposts and cannons outside, a wall with a gate, radar, factory and power plant behind it, and the headquarters deepest inside. Your tasks are the targets, from the outside in. With the right mouse button you turn the land and look at it from above or from the side. The machines on the road are your crew: scout cars, the Coder's tanks, QA's rocket launchers, the CTO's helicopters. The tanks fire while the model's code comes in, and faster when it writes more; the code itself runs across the wall screen. The story is real: who is at work, what is under attack, what failed and what fell all comes from the program's log. Only which tank or cannon gets hit in between is for show.

![The battle from the side: tanks burn in front of the gate, rockets fly into the fortress, and the headquarters stands behind the wall](docs/images/battle.jpg)

Every order gets a fortress of its own, in one of eight landscapes. Six of them:

![Six fortresses: in the woods, in the snow, in a canyon, between streams of lava, by the sea, and in a ruined city](docs/images/landscapes.jpg)

ABCC is one program. No Docker, no database server, no account. The model runs in [LM Studio](https://lmstudio.ai) on your graphics card.

## What happens with an order

1. **You say what you want.** For something bigger, the CTO reads your repository, asks a question or two if it has to, and shows you the tasks. You start them, or you ask for another plan.
2. **The crew goes to work** in a copy of your repository. The Scout looks around, the Coder writes, and your own tests decide whether the work is good. Then QA reads it, and at the end of an order with several tasks it reads all of them together. A model's opinion never counts as a pass.
3. **You can step in.** Pause, redirect with a sentence, or stop. A command that ABCC doesn't know waits for your click. And when the crew gets stuck, ask the CTO what went wrong: you talk about it, you see what the crew will be told, and it goes on when you say so.
4. **Somebody else can read it once more,** if you want that: Grok or Claude. Something serious goes back to the crew, once. This is off until you turn it on, because your code leaves the computer for it.
5. **You read the change and accept it.** It becomes one commit on your branch. Or you send it back with a sentence, or throw it away.

| The plan | The result | The statistics |
|---|---|---|
| ![The CTO's plan, and the button that starts it](docs/images/plan.jpg) | ![All tests pass, and QA still found a name that can't be read back. Below it the change, line by line](docs/images/result.jpg) | ![Won and lost by level and by model, and the orders to watch again](docs/images/statistics.jpg) |

![Out in the field: seven of 63 tests failed, so the tanks burn while QA's rockets are still in the air. The next wave comes with the next try](docs/images/field.jpg)

Every order can be watched again like a film. You hear real guns, 96 radio voices comment on the battle, and a metal band plays as long as somebody fights. Each of them has its own volume, and one switch turns everything off. If "under attack" is not your language, another switch says "in work".

## Start

You need:

- [LM Studio](https://lmstudio.ai) with a model that can use tools. ABCC is built and tried with Qwen 3.6 35B-A3B on a graphics card with 16 GB.
- [Git](https://git-scm.com) 2.40 or newer.

**On Windows**, download `abcc.exe` from the [latest release](https://github.com/mrdushidush/agent-battle-command-center/releases/latest) and put it into a folder that is on your `PATH`. It is not signed, so Windows warns at the first start: *More info*, then *Run anyway*.

**Or build it yourself**, on Windows or Linux. For that you need [Rust](https://rustup.rs) and [Node.js](https://nodejs.org) 22 or newer as well. From version 25 on, Node.js comes without `corepack`: run `npm install -g corepack` once.

```sh
git clone https://github.com/mrdushidush/agent-battle-command-center
cd agent-battle-command-center
corepack pnpm install
corepack pnpm build
cargo install --path crates/abcc --locked
```

Then, in a repository of yours:

```sh
abcc serve
```

Your browser opens with the war room. Pick and load a model at the top right, then write in the middle what you want done. To begin with an empty folder, press the name of the repository at the top left and then **New project**.

LM Studio's server has to be on (in LM Studio under *Developer*). ABCC never loads a second model beside the one that is there.

**Which projects work:** Rust, Python, JavaScript and TypeScript, with the tests they already have. For everything else you type in the command that checks the work. A project without any check can be worked on, but ABCC asks you instead of calling the work good.

## In the terminal

The same crew works without the browser:

```sh
export ABCC_MODEL="<the name from lms ps>"  # once per terminal; in PowerShell: $env:ABCC_MODEL = "…"
abcc chat "add a --port flag to serve"     # you talk, it edits, you accept
abcc board                                 # every task, and what it waits for
```

In the terminal you name the model yourself, there is no default. `lms ps` shows what LM Studio has loaded.

All of it on one page: [the cheat sheet](docs/CHEATSHEET.md). With the reasons, and what to do when a task gets stuck: [the long version](docs/USING.md).

## What you should know

- **It is not a sandbox.** Code that a model writes runs with your rights when the tests run. ABCC limits what can go wrong, it can't rule it out. [SECURITY.md](SECURITY.md) says what stops what, and what nothing stops.
- **What leaves your computer:** nothing, unless you pick a reviewer. Then the order, the change and the changed files go to xAI or Anthropic, and the log lists each sending.
- **A local model is no senior programmer.** It is good at tasks with a clear end that a test can check. Read what it did before you accept it. That is what the result page is for.
- It is developed on Windows 11. The tests also run on Linux. Nobody has tried it on a Mac.

## How it is built

A Rust program with an append-only log in SQLite. The board, the war room, the replay and the statistics are all drawn from that log. Each try works in a git worktree of its own, and the checks compare before and after. The war room is React and WebGL2 without a 3D library.

The numbers in the source comments (`F146`, `ADR-0004`) point to [abcc-research](https://github.com/mrdushidush/abcc-research), where the measurements behind the design are.

## Where it comes from

The first ABCC, from January 2026, was my first open source project: TypeScript, Python, Docker and Ollama. It is complete under the tag [`legacy-final`](https://github.com/mrdushidush/agent-battle-command-center/tree/legacy-final). Version 1.0 keeps its war room, its crew and its voices, and has a new engine. [CREDITS.md](CREDITS.md) names everybody who helped.

Its sister [claudette](https://github.com/mrdushidush/claudette) is a coding agent in a single program for the terminal, with a benchmark for local models.

Ideas and bug reports are welcome: [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT or Apache 2.0, as you like.
