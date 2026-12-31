//! `abcc serve` with its buttons, against a model server that only pretends.
//!
//! The pretend server answers like LM Studio does, down to the part that costs a
//! computer its breath: a request that names a model which is not loaded loads
//! it, next to whatever is there.

use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command as OsCommand, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use abcc::cli::{Command, Invocation, Run};
use abcc_core::event::{Control, Event};
use abcc_core::seq::{Seq, TaskId};
use abcc_core::task::{AbortReason, TaskState};
use abcc_store::Store;
use reqwest::blocking::Client;
use serde_json::{Value, json};

const MODEL: &str = "the-one";

// ---------------------------------------------------------------------------
// the pretend model server
// ---------------------------------------------------------------------------

/// What the model does when it is asked something.
#[derive(Clone)]
enum Mood {
    /// Thinks and never stops.
    Thinks,
    /// Looks around, one step after the other, and never gets to work.
    Looks,
    /// Says that it is done and has done nothing.
    Idles,
    /// Runs this command as soon as it may, and is done after it.
    Runs(&'static str),
}

struct Brain {
    loaded: Mutex<Vec<String>>,
    /// The body of every request for words.
    asked: Mutex<Vec<Value>>,
    mood: Mood,
}

impl Brain {
    fn start(loaded: &[&str], mood: Mood) -> (Arc<Brain>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let base = format!("http://{}/v1", listener.local_addr().expect("address"));
        let brain = Arc::new(Brain {
            loaded: Mutex::new(loaded.iter().map(|m| (*m).to_owned()).collect()),
            asked: Mutex::default(),
            mood,
        });
        let answering = Arc::clone(&brain);
        thread::spawn(move || {
            for socket in listener.incoming().flatten() {
                let brain = Arc::clone(&answering);
                // A page that hangs up in the middle is an error here and the
                // point of the test there.
                thread::spawn(move || drop(brain.answer(&socket)));
            }
        });
        (brain, base)
    }

    fn answer(&self, mut socket: &TcpStream) -> io::Result<()> {
        let mut reader = BufReader::new(socket);
        let mut first = String::new();
        reader.read_line(&mut first)?;
        let mut length = 0;
        loop {
            let mut line = String::new();
            reader.read_line(&mut line)?;
            if line.trim().is_empty() {
                break;
            }
            if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                length = n.trim().parse().unwrap_or(0);
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body)?;

        if first.starts_with("GET") {
            let models: Vec<Value> = self
                .loaded
                .lock()
                .expect("lock")
                .iter()
                .map(|id| json!({"id": id, "state": "loaded", "loaded_context_length": 32000}))
                .chain([json!({"id": "on-the-disk", "state": "not-loaded"})])
                .collect();
            return plain(socket, &json!({ "data": models }));
        }
        let asked: Value = serde_json::from_slice(&body).expect("json");
        let model = asked["model"].as_str().expect("a model").to_owned();
        let streams = asked["stream"] == json!(true);
        self.asked.lock().expect("lock").push(asked.clone());
        {
            let mut loaded = self.loaded.lock().expect("lock");
            if !loaded.contains(&model) {
                loaded.push(model);
            }
        }
        if !streams {
            return plain(
                socket,
                &json!({"choices": [{"message": {"content": "ready"}, "finish_reason": "stop"}],
                        "usage": {"prompt_tokens": 9, "completion_tokens": 1}}),
            );
        }
        socket.write_all(
            b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
        )?;
        self.stream(socket, &asked)
    }

    fn stream(&self, socket: &TcpStream, asked: &Value) -> io::Result<()> {
        let has = |tool: &str| {
            asked["tools"]
                .as_array()
                .is_some_and(|t| t.iter().any(|t| t["function"]["name"] == tool))
        };
        let answered = asked["messages"].to_string().contains("tool_call_id");
        match self.mood {
            Mood::Thinks => loop {
                chunk(
                    socket,
                    &json!({"reasoning_content": "still thinking "}),
                    None,
                )?;
                thread::sleep(Duration::from_millis(20));
            },
            Mood::Looks if has("list_files") => {
                thread::sleep(Duration::from_millis(120));
                call(socket, "list_files", &json!({"path": "."}))
            }
            Mood::Runs(command) if has("bash") && !answered => {
                call(socket, "bash", &json!({ "command": command }))
            }
            Mood::Looks | Mood::Idles | Mood::Runs(_) => {
                chunk(socket, &json!({"content": "Done."}), None)?;
                chunk(socket, &json!({}), Some("stop"))
            }
        }
    }

    fn asked(&self) -> Vec<Value> {
        self.asked.lock().expect("lock").clone()
    }

    /// Whether any request carried these words.
    fn was_told(&self, words: &str) -> bool {
        self.asked().iter().any(|a| a.to_string().contains(words))
    }
}

fn plain(mut socket: &TcpStream, body: &Value) -> io::Result<()> {
    let body = body.to_string();
    write!(
        socket,
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\
         connection: close\r\n\r\n{body}",
        body.len()
    )
}

fn chunk(mut socket: &TcpStream, delta: &Value, finish: Option<&str>) -> io::Result<()> {
    let body = json!({"choices": [{"delta": delta, "finish_reason": finish}]});
    write!(socket, "data: {body}\n\n")?;
    if finish.is_some() {
        let usage = json!({"choices": [], "usage": {"prompt_tokens": 9, "completion_tokens": 5}});
        write!(socket, "data: {usage}\n\ndata: [DONE]\n\n")?;
    }
    Ok(())
}

fn call(socket: &TcpStream, tool: &str, arguments: &Value) -> io::Result<()> {
    chunk(
        socket,
        &json!({"tool_calls": [{"index": 0, "id": "c1", "type": "function",
                "function": {"name": tool, "arguments": arguments.to_string()}}]}),
        None,
    )?;
    chunk(socket, &json!({}), Some("tool_calls"))
}

// ---------------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------------

/// Ends with the test, before its folder goes.
struct Program(Child);

impl Drop for Program {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Page {
    _serve: Program,
    _dir: tempfile::TempDir,
    home: PathBuf,
    /// `http://127.0.0.1:port` and the key.
    at: (String, String),
    client: Client,
}

fn git(cwd: &Path, args: &[&str]) {
    let out = OsCommand::new("git")
        .current_dir(cwd)
        .args(args)
        .output()
        .expect("git");
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

impl Page {
    fn open(base: &str) -> Page {
        Page::with(base, Some(MODEL))
    }

    /// `None` for somebody who named no model.
    fn with(base: &str, model: Option<&str>) -> Page {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join("subject");
        git(dir.path(), &["init", "-q", "-b", "main", "subject"]);
        git(&root, &["config", "user.email", "test@example.invalid"]);
        git(&root, &["config", "user.name", "test"]);
        fs::write(root.join("notes.txt"), "one\n").expect("write");
        git(&root, &["add", "-A"]);
        git(&root, &["commit", "-qm", "first"]);

        let home = dir.path().join("home");
        // The real program, with its own output: a run that waits for something
        // only `main` holds is a thing a call into the library can't show.
        let mut serve = OsCommand::new(env!("CARGO_BIN_EXE_abcc"));
        serve
            .args(["serve", "--no-open", "--port", "0", "--url", base])
            .arg("--home")
            .arg(&home)
            .current_dir(&root)
            .env_remove("ABCC_MODEL")
            .env_remove("ABCC_MODEL_FINGERPRINT")
            .stdin(Stdio::null())
            .stdout(Stdio::piped());
        if let Some(model) = model {
            serve.args(["--model", model]);
        }
        let mut serve = Program(serve.spawn().expect("abcc"));
        let mut lines = BufReader::new(serve.0.stdout.take().expect("output")).lines();
        let link = lines
            .by_ref()
            .map_while(Result::ok)
            .find_map(|l| {
                let (at, key) = l.trim().split_once("/#key=")?;
                Some((at.to_owned(), key.to_owned()))
            })
            .expect("a link");
        // Read to the end, or the program waits for somebody to do it.
        thread::spawn(move || lines.map_while(Result::ok).for_each(drop));
        Page {
            _serve: serve,
            _dir: dir,
            home,
            at: link,
            client: Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
                .expect("client"),
        }
    }

    fn task(&self, title: &str) -> TaskId {
        let mut store = self.log();
        let mission = store
            .append(Event::MissionCreated {
                title: "test".to_owned(),
            })
            .expect("mission");
        TaskId::at(
            store
                .append(Event::TaskCreated {
                    mission: abcc_core::seq::MissionId::at(mission.seq),
                    title: title.to_owned(),
                    prompt: title.to_owned(),
                })
                .expect("task")
                .seq,
        )
    }

    fn log(&self) -> Store {
        let repo = self.home.with_file_name("subject");
        let home = abcc::Home::resolve(Some(self.home.clone()), &repo).expect("home");
        Store::open(&home.log()).expect("log")
    }

    fn press(&self, order: &Value) -> (u16, String) {
        let answer = self
            .client
            .post(format!("{}/api/order", self.at.0))
            .header("Authorization", format!("Bearer {}", self.at.1))
            .body(order.to_string())
            .send()
            .expect("answer");
        (answer.status().as_u16(), answer.text().expect("text"))
    }

    fn do_press(&self, order: &Value) {
        assert_eq!(self.press(order), (204, String::new()), "{order}");
    }

    fn state(&self, task: TaskId) -> TaskState {
        self.log()
            .tasks()
            .expect("tasks")
            .into_iter()
            .find(|row| row.id == task)
            .expect("the task")
            .state
    }

    fn events(&self) -> Vec<(Seq, Event)> {
        self.log()
            .read_from(Seq::new(0), 10_000)
            .expect("read")
            .into_iter()
            .map(|l| (l.seq, l.event))
            .collect()
    }

    /// The newest of these server-sent events that a page opened now is told.
    fn told(&self, name: &str) -> Option<Value> {
        let answer = self
            .client
            .get(format!("{}/api/events/0", self.at.0))
            .header("Authorization", format!("Bearer {}", self.at.1))
            .send()
            .expect("stream");
        let mut found = None;
        let mut current = String::new();
        for line in BufReader::new(answer).lines() {
            let line = line.expect("line");
            if let Some(event) = line.strip_prefix("event: ") {
                event.clone_into(&mut current);
            } else if let Some(data) = line.strip_prefix("data: ") {
                if current == name {
                    found = serde_json::from_str(data).ok();
                }
                if current == "live" {
                    return found;
                }
                current.clear();
            }
        }
        found
    }

    /// Waits until this task is being worked on.
    fn goes_on(&self, task: TaskId) {
        let from = Instant::now();
        while !matches!(self.state(task), TaskState::Engaged { .. }) {
            if from.elapsed() > Duration::from_secs(12) {
                let events = self.events();
                let last = &events[events.len().saturating_sub(12)..];
                panic!("{task} did not go on: {:?}, {last:#?}", self.told("status"));
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    /// Waits for the end of the run, and answers with what went wrong.
    fn over(&self) -> Option<String> {
        wait("the end of the run", || {
            let status = self.told("status")?;
            (status["running"] == json!(false))
                .then(|| status["trouble"].as_str().map(str::to_owned))
        })
    }
}

fn wait<T>(what: &str, mut look: impl FnMut() -> Option<T>) -> T {
    let from = Instant::now();
    loop {
        if let Some(found) = look() {
            return found;
        }
        assert!(from.elapsed() < Duration::from_secs(12), "no {what}");
        thread::sleep(Duration::from_millis(20));
    }
}

// ---------------------------------------------------------------------------
// the buttons
// ---------------------------------------------------------------------------

#[test]
fn the_page_hears_the_model_think_and_can_redirect_and_stop_it() {
    let (brain, base) = Brain::start(&[MODEL], Mood::Thinks);
    let page = Page::open(&base);
    let task = page.task("add a line");
    let id = task.born().get();
    page.do_press(&json!({"order": "start"}));
    let said = wait("thinking", || page.told("said"));
    assert_eq!(said[0]["kind"], "thinking");
    assert_eq!(page.told("status").expect("status")["running"], json!(true));

    page.do_press(&json!({"order": "redirect", "task": id, "prompt": "write it in French"}));
    wait("the new words", || {
        brain.was_told("write it in French").then_some(())
    });

    page.do_press(&json!({"order": "stop", "task": id}));
    assert_eq!(page.over(), None);
    assert!(
        matches!(page.state(task), TaskState::Aborted { .. }),
        "{:?}",
        page.state(task)
    );
    let late = page.press(&json!({"order": "pause", "task": id}));
    assert_eq!(late.0, 409, "{}", late.1);
}

#[test]
fn a_paused_task_waits_goes_on_first_and_can_be_removed() {
    let (brain, base) = Brain::start(&[MODEL], Mood::Looks);
    let page = Page::open(&base);
    let paused = page.task("the paused one");
    let id = paused.born().get();
    let other = page.task("the other one");
    page.do_press(&json!({"order": "start"}));
    wait("a step", || {
        page.events()
            .iter()
            .any(|(_, e)| matches!(e, Event::ToolCallEnded { .. }))
            .then_some(())
    });
    page.do_press(&json!({"order": "pause", "task": id}));
    assert_eq!(page.over(), None);
    assert!(matches!(page.state(paused), TaskState::Holding { .. }));
    // Pause holds everything: the task behind it has not begun.
    assert_eq!(page.state(other), TaskState::Queued);

    // Pressed again and again while the run comes down: whenever it is taken, the
    // page knows about the new run and can steer it.
    for _ in 0..6 {
        page.do_press(&json!({"order": "continue", "task": id}));
        page.goes_on(paused);
        page.do_press(&json!({"order": "pause", "task": id}));
        wait("the pause", || {
            matches!(page.state(paused), TaskState::Holding { .. }).then_some(())
        });
    }
    page.do_press(&json!({"order": "continue", "task": id}));
    page.goes_on(paused);
    assert_eq!(page.told("status").expect("status")["running"], json!(true));
    page.do_press(&json!({"order": "pause", "task": id}));
    assert_eq!(page.over(), None);

    let before = brain.asked().len();
    page.do_press(&json!({"order": "continue", "task": id}));
    page.goes_on(paused);
    assert_eq!(page.state(other), TaskState::Queued);
    assert!(brain.asked().len() > before);
    page.do_press(&json!({"order": "pause", "task": id}));
    assert_eq!(page.over(), None);

    page.do_press(&json!({"order": "redirect", "task": id, "prompt": "only the title"}));
    wait("the new words", || {
        brain.was_told("only the title").then_some(())
    });
    page.do_press(&json!({"order": "pause", "task": id}));
    assert_eq!(page.over(), None);
    let applied = page.events().iter().any(|(_, e)| {
        matches!(e, Event::ControlApplied { control: Control::Redirect { prompt }, .. }
            if prompt == "only the title")
    });
    assert!(applied);

    page.do_press(&json!({"order": "stop", "task": id}));
    assert!(matches!(
        page.state(paused),
        TaskState::Aborted {
            reason: AbortReason::Operator { .. },
            ..
        }
    ));
}

/// The crew gave up and asks. An answer in words is all it takes to go on.
#[test]
fn a_task_that_needs_the_operator_goes_on_with_their_words() {
    let (brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let task = page.task("add a line");
    let id = task.born().get();
    page.do_press(&json!({"order": "start"}));
    wait("the question", || {
        matches!(page.state(task), TaskState::AwaitingOrders { .. }).then_some(())
    });
    assert_eq!(page.over(), None);
    let tries = |page: &Page| {
        let started = |e: &Event| matches!(e, Event::AttemptStarted { .. });
        page.events().iter().filter(|(_, e)| started(e)).count()
    };
    let before = tries(&page);

    // Going on without a word would only ask the same thing again.
    let (status, why) = page.press(&json!({"order": "continue", "task": id}));
    assert_eq!(
        (status, why.as_str()),
        (409, "Only a paused task can go on.")
    );

    page.do_press(&json!({"order": "redirect", "task": id, "prompt": "write it in notes.txt"}));
    wait("the words to arrive", || {
        brain.was_told("write it in notes.txt").then_some(())
    });
    wait("the next question", || {
        matches!(page.state(task), TaskState::AwaitingOrders { .. }).then_some(())
    });
    assert!(tries(&page) > before);
    assert_eq!(page.over(), None);
    assert!(page.events().iter().any(|(_, e)| {
        matches!(e, Event::OperatorAnswered { answer, .. } if answer == "write it in notes.txt")
    }));
}

#[test]
fn an_unknown_command_waits_for_the_answer() {
    let command = "echo two > made.txt";
    let (brain, base) = Brain::start(&[MODEL], Mood::Runs(command));
    let page = Page::open(&base);
    let task = page.task("make a file");
    page.do_press(&json!({"order": "start"}));
    let question = || {
        page.events().iter().rev().find_map(|(seq, e)| match e {
            Event::PermissionAsked { task: of, command } => {
                assert_eq!((*of, command.as_str()), (task, "echo two > made.txt"));
                Some(*seq)
            }
            _ => None,
        })
    };
    let asked = wait("the question", question);
    thread::sleep(Duration::from_millis(300));
    assert!(!brain.was_told("exit 0"), "it ran before the answer");

    // An answer to some other question changes nothing.
    let wrong = page.press(&json!({"order": "answer", "asked": 1, "allowed": true}));
    assert_eq!(wrong.0, 409, "{}", wrong.1);

    page.do_press(&json!({"order": "answer", "asked": asked.get(), "allowed": false}));
    wait("the refusal", || brain.was_told("said no").then_some(()));
    let again = page.press(&json!({"order": "answer", "asked": asked.get(), "allowed": true}));
    assert_eq!(again.0, 409, "{}", again.1);

    // Whatever comes next, a question that is still open ends with a stop.
    let next = wait("the second try, or the end", || {
        let newest = question().filter(|q| *q != asked);
        let over = page.told("status")?["running"] == json!(false);
        (newest.is_some() || over).then_some(newest)
    });
    if next.is_some() {
        page.do_press(&json!({"order": "stop", "task": task.born().get()}));
    }
    assert_eq!(page.over(), None);
}

#[test]
fn a_second_model_is_never_loaded() {
    // Another one is there: nothing at all is asked for ours.
    let (brain, base) = Brain::start(&["another"], Mood::Thinks);
    let page = Page::open(&base);
    page.task("add a line");
    page.do_press(&json!({"order": "start"}));
    let trouble = page.over().expect("a reason");
    assert!(trouble.contains("model"), "{trouble}");
    assert_eq!(brain.asked(), Vec::<Value>::new());
    assert_eq!(*brain.loaded.lock().expect("lock"), ["another"]);

    // Nobody named one: the one that is loaded is the one that is meant.
    let (brain, base) = Brain::start(&["another"], Mood::Thinks);
    let page = Page::with(&base, None);
    page.task("add a line");
    page.do_press(&json!({"order": "start"}));
    wait("thinking", || page.told("said"));
    assert!(brain.asked().iter().all(|a| a["model"] == "another"));

    // Nobody named one and nothing is loaded: said, and not guessed.
    let (brain, base) = Brain::start(&[], Mood::Thinks);
    let page = Page::with(&base, None);
    page.do_press(&json!({"order": "start"}));
    let trouble = page.over().expect("a reason");
    assert!(trouble.starts_with("No model is loaded."), "{trouble}");
    assert_eq!(brain.asked(), Vec::<Value>::new());

    // Nothing is there: one request loads ours, and the run goes on with it.
    let (brain, base) = Brain::start(&[], Mood::Thinks);
    let page = Page::open(&base);
    let task = page.task("add a line");
    page.do_press(&json!({"order": "start"}));
    wait("thinking", || page.told("said"));
    assert_eq!(*brain.loaded.lock().expect("lock"), [MODEL]);

    // And a second run beside this one is refused.
    let second = Invocation {
        repo: Some(page.home.with_file_name("subject")),
        home: Some(page.home.clone()),
        command: Command::Fleet(Box::new(Run {
            model: Some(MODEL.to_owned()),
            base_url: Some(base),
            ..Run::default()
        })),
    };
    let refused = abcc::dispatch(&second, &mut Vec::new()).expect_err("two runs");
    assert!(refused.to_string().contains("Another run"), "{refused}");
    assert!(matches!(page.state(task), TaskState::Engaged { .. }));
    page.do_press(&json!({"order": "stop", "task": task.born().get()}));
    assert_eq!(page.over(), None);
}
