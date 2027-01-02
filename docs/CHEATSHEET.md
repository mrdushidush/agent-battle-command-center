# abcc, on one page

You put a job on a board. A local model tries it in a scratch copy of your repo.
A gate runs your real checks on the result. If everything passes, you read the
diff and commit it. That is the whole tool.

**You never have to remember any of this.** Type `abcc board`; every row tells
you the command it is waiting for.

```powershell
abcc board
```
```
t14978 STANDING BY            STARTER 2: AttemptOutcome::why    abcc run --task t14978
t13055 MISSION ACCOMPLISHED   Seq::forward saturating           abcc land t13055
t14977 INTERVENTION REQUIRED  STARTER 1: Seq::distance          abcc replay t14977
```

Do what the right-hand column says. Then run `abcc board` again. That is the loop.

## Working on it together: `abcc chat`

The daily way in. You talk, the model edits, in a scratch copy of your repo.

```powershell
abcc chat "add a --port flag to serve"      # a new task, worked on as a conversation
abcc chat --task t42                        # pick one up where it was left
```

| while it works | at the `you>` prompt |
|---|---|
| **Esc** or **Ctrl-C** stops the turn; then say what to do instead | anything you type goes to the model |
| | `/diff` what it has changed so far |
| | `/done` run your checks; if they pass you see the diff and `y` lands it |
| | `/quit` stop and keep the work (`abcc chat --task t42` resumes) |

If a check refuses the change, say *yes* to keep going: the model sees what the
check said and carries on in the same conversation. The time between the diff
appearing and your `y` is recorded as your review; you do not type it.

A long chat does not run out of room. Old tool output is cleared first, and past
half the model's window everything but the task and the last dozen messages
becomes one summary (`abcc: compact: ...` says when). The work in the tree is
never touched; if the model seems to have forgotten something, tell it again.

## The three words the board answers with

| | what it means | what you do |
|---|---|---|
| **STANDING BY** | queued, nobody has tried it | `abcc run --task t42` |
| **MISSION ACCOMPLISHED** | every check passed | `abcc land t42`, then `abcc review t42 <minutes>` |
| **INTERVENTION REQUIRED** | it stopped and wants you | `abcc replay t42` to see why |

Anything else is finished and the board hides it. `abcc board --all` if you want
the graveyard.

## Starting work

```powershell
abcc task "<what to change>" --title "<short name>"
```

Then `abcc run --task t42`. It prints as it goes and takes a few minutes.

## When it says INTERVENTION REQUIRED

`abcc replay t42` prints one screen: what it tried, which tools it called, and
the line that stopped it. The last line, `ended`, is the answer.

Then pick one:

```powershell
abcc take t42 ; abcc release t42 ; abcc run --task t42   # try again
abcc take t42                                            # do it yourself
abcc reject t42 --note "<why>"                           # drop it
```

⚠ `abcc run` alone will not restart it. A run starts from STANDING BY, and
`take` then `release` is what puts it back there.

In the war room a stuck task has three buttons. **Try again** sends the crew off
once more, as it is. **Talk to the CTO** has the CTO read what the crew left and
tell you in plain words what went wrong. You talk about it, and when it is clear
what should be different, you see what the crew will be told. It goes on when you
press *Yes, go on with this*, and not before. If you know better already, write it
there and press *Tell the crew directly*. If the work is done already, press *Close it
as done*: the checks run once more over everything the crew did, without a model, and if
they agree the task is won. **Remove** takes the task off the board.

## Landing

`abcc land t42` applies the diff to your branch and commits it. It refuses if
your checkout is dirty, so commit your own work first.

`abcc review t42 <minutes>` afterwards records how long **you** spent reading
it. That number is the only thing this project is scored on, and it is the one
command nobody but you may type.

On the page of `abcc serve`, press **Look**: it shows the diff and the checks.
**Accept** is the same as `abcc land`, **Send back** gives the crew your words and
lets them go on, **Throw away** ends the task.

## An order that is more than one task

On the page of `abcc serve`, press **Give an order** and write what you want in
your own words. **Make a plan** has the CTO read the repository. It may ask you a
few questions, once, and then it shows the tasks. You start them, leave some out,
ask for another plan, or drop the order. They run one after the other, each on
the work of the one before it, and you accept all of it as one commit. For
something small, **Do it right away** puts one task on the board without a plan.

When the last of several tasks is won, QA reads all of them together and looks for
what was ordered and is not there, and for parts that don't fit together. What it
says stands beside the result. It decides nothing, and you don't have to wait for
it. **Send it back with this** gives the crew what it found.

## How the work is checked, and other projects

```powershell
abcc checks                      # what decides here whether a task is done
abcc checks "npm run verify"     # this command from now on
abcc checks --default            # again what the repository says itself
abcc new my-app --kind page      # a new project: rust, python, js, ts or page
```

Without a word from you it is `cargo test`, `pytest`, or the test, typecheck and
lint scripts of `package.json`. A command of your own counts as passed when it
ends with 0.

On the page of `abcc serve`, press the name of the repository: there you change
the check, open another project, or make a new one. Started outside of a
repository, `abcc serve` opens the last one.

## Somebody who reads it once more

On the page of `abcc serve`, press **More** and then **Reviewer**: **Nobody** (as it
comes), **Grok** or **Claude**. When an order is done, the reviewer reads all of
it once. Something serious goes back to the crew, once; then it is your turn.
Your checks still decide, and you still accept.

- The work leaves your computer for this, to xAI or to Anthropic. The page says
  what goes out.
- Grok needs its own program and a subscription: `grok login`.
- Claude costs money for each review, and the result says how much. Sign in with
  `ant auth login`, or set `ANTHROPIC_API_KEY` before you start `abcc`. (The `ant`
  program: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart)

Runs in a terminal are not reviewed by anybody but you: `abcc review`.

## How it went, and seeing it again

On the page of `abcc serve`, at the top right:

- **Statistics** counts what was won and lost in this project, by level and by
  model, and lists the orders.
- **Watch again**, there and on every finished task, plays an order back. The
  slider jumps to any moment, and **Back to now** ends it. A run that is going on
  is not disturbed by it.
- **Sound**, under **More**, switches everything on or off, and has a slider each for everything,
  the weapons, the radio voices and the music. While you watch an order again it is beside
  **Back to now**. **Plain words** says "In work" for "Under attack", and so on.

## Three commands for looking

* `abcc replay t42` — one task, after the fact. Start here, always.
* `abcc watch` — the live console, every event as it happens. It is a
  firehose on purpose. `q` quits.
* `abcc serve` — the war room in your browser, fed by the same log. It opens the
  page itself; the link it prints holds the key, so keep it to yourself. The
  plain list of events is at `/log`. **Start** flies the waiting tasks, and each
  task has **Pause**, **Continue**, **Redirect** and **Stop**. A command that
  `abcc` doesn't know waits for your yes. Ctrl+C in the terminal ends the page
  and the run it started. `abcc task "…" --level 7` gives a task
  a larger base on the land; the number changes nothing else.

## Before the first run of the day

```powershell
lms ps
abcc check
```

`abcc` has to know which model you mean: `$env:ABCC_MODEL = "<the name from lms ps>"`
(in bash `export ABCC_MODEL="…"`), or `--model` behind the command. [USING.md](USING.md#once-ever)
shows how to set it once for good.

`lms ps` shows what is loaded. **Never load a second model:** two don't fit on
the card, and the PC freezes. When nothing is loaded, `abcc` loads the model you
name, for one job at a time. When another model is loaded, `abcc` refuses instead
of loading a second one: unload it first, or name it with `--model`.

If `abcc check` says *model confirmed*, you are good.

With `abcc serve`, the page does this: press the model at the top right to load another one,
or to set its context length, thinking and the rest.

## The only trap worth knowing

**Land one change before you run the next task that touches the same file.** Two
runs against the same starting point collide when the second one lands.
