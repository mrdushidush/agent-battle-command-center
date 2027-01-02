//! `abcc serve` with its buttons, against a model server that only pretends.
//!
//! The pretend server answers like LM Studio does, down to the part that costs a
//! computer its breath: a request that names a model which is not loaded loads
//! it, next to whatever is there.

mod reviews;
mod wholes;

use std::ffi::OsString;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command as OsCommand, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use abcc::cli::{Command, Invocation, Run, TaskRef};
use abcc_core::attempt::{AttemptOutcome, Cause};
use abcc_core::event::{Control, Event};
use abcc_core::outcome::{Measurement, Outcome};
use abcc_core::seq::{AttemptId, CheckpointId, MissionId, PromptId, Seq, TaskId, UnitId};
use abcc_core::task::{AbortReason, Command as Step, TaskState};
use abcc_store::{Base, Store};
use abcc_vcs::{Repo, Sha, checkpoint_ref};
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
    /// A CTO with three tasks in mind, that asks first when it is told to.
    /// Everybody else is slow and does nothing.
    Plans,
}

struct Brain {
    loaded: Mutex<Vec<String>>,
    /// The body of every request for words.
    asked: Mutex<Vec<Value>>,
    mood: Mood,
    /// Whether it has LM Studio's own door, which older ones don't.
    studio: bool,
    /// The body of every order to load a model.
    loads: Mutex<Vec<Value>>,
    /// The most models that were ever loaded at the same time.
    most: AtomicUsize,
}

impl Brain {
    fn start(loaded: &[&str], mood: Mood) -> (Arc<Brain>, String) {
        Brain::open(loaded, mood, false)
    }

    /// Like an LM Studio that can be told to load and unload.
    fn studio(loaded: &[&str], mood: Mood) -> (Arc<Brain>, String) {
        Brain::open(loaded, mood, true)
    }

    fn open(loaded: &[&str], mood: Mood, studio: bool) -> (Arc<Brain>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let base = format!("http://{}/v1", listener.local_addr().expect("address"));
        let brain = Arc::new(Brain {
            loaded: Mutex::new(loaded.iter().map(|m| (*m).to_owned()).collect()),
            asked: Mutex::default(),
            mood,
            studio,
            loads: Mutex::default(),
            most: AtomicUsize::new(loaded.len()),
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

        if self.studio && first.contains("/api/v1/models") {
            return self.manage(socket, &first, &body);
        }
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

    /// LM Studio's own door: the list, loading and unloading.
    fn manage(&self, socket: &TcpStream, first: &str, body: &[u8]) -> io::Result<()> {
        if first.starts_with("GET") {
            let loaded = self.loaded.lock().expect("lock").clone();
            let loads = self.loads.lock().expect("lock").clone();
            let model = |key: &str, kind: &str| {
                let config = loads.iter().rev().find(|l| l["model"] == key).cloned();
                let config = config.unwrap_or_else(|| json!({"context_length": 32000}));
                let instances: Vec<Value> = loaded
                    .iter()
                    .filter(|l| *l == key)
                    .map(|id| json!({"id": id, "config": config}))
                    .collect();
                json!({"type": kind, "key": key, "display_name": format!("The {key}"),
                       "size_bytes": 9, "max_context_length": 65536,
                       "loaded_instances": instances,
                       "capabilities": {"trained_for_tool_use": true, "reasoning":
                           {"allowed_options": ["off", "on"], "default": "on"}}})
            };
            let models = [
                model(MODEL, "llm"),
                model("another", "llm"),
                model("too-big", "llm"),
                model("doubled", "llm"),
                model("finder", "embedding"),
            ];
            return plain(socket, &json!({ "models": models }));
        }
        let order: Value = serde_json::from_slice(body).expect("json");
        if let Some(id) = order["instance_id"].as_str() {
            self.loaded.lock().expect("lock").retain(|l| l != id);
            return plain(socket, &json!({ "instance_id": id }));
        }
        self.loads.lock().expect("lock").push(order.clone());
        thread::sleep(Duration::from_millis(400));
        let model = order["model"].as_str().expect("a model");
        if model == "too-big" {
            let why = json!({"error": {"message": "not enough memory"}});
            return answer(socket, "500 Internal Server Error", &why);
        }
        let mut loaded = self.loaded.lock().expect("lock");
        loaded.push(model.to_owned());
        // What another program does at the same moment.
        if model == "doubled" {
            loaded.push("another".to_owned());
        } else {
            self.most.fetch_max(loaded.len(), Ordering::SeqCst);
        }
        plain(socket, &json!({"instance_id": model, "status": "loaded"}))
    }

    fn held(&self) -> Vec<String> {
        self.loaded.lock().expect("lock").clone()
    }

    fn stream(&self, socket: &TcpStream, asked: &Value) -> io::Result<()> {
        let has = |tool: &str| {
            asked["tools"]
                .as_array()
                .is_some_and(|t| t.iter().any(|t| t["function"]["name"] == tool))
        };
        let answered = asked["messages"].to_string().contains("tool_call_id");
        if asked["response_format"]["json_schema"]["name"] == "whole" {
            // The first time it takes until somebody has had enough of it.
            let times = self.times_told("An order is done");
            while times == 1 && asked.to_string().contains("THINK LONG") {
                chunk(socket, &json!({"reasoning_content": "hm "}), None)?;
                thread::sleep(Duration::from_millis(20));
            }
            chunk(socket, &json!({"content": wholes::REPORT}), None)?;
            return chunk(socket, &json!({}), Some("stop"));
        }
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
            Mood::Plans if !asked["response_format"].is_null() => {
                chunk(
                    socket,
                    &json!({"content": planned(asked).to_string()}),
                    None,
                )?;
                chunk(socket, &json!({}), Some("stop"))
            }
            Mood::Looks | Mood::Idles | Mood::Runs(_) | Mood::Plans => {
                if matches!(self.mood, Mood::Plans) {
                    thread::sleep(Duration::from_millis(150));
                }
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
        self.times_told(words) > 0
    }

    fn times_told(&self, words: &str) -> usize {
        let asked = self.asked();
        asked
            .iter()
            .filter(|a| a.to_string().contains(words))
            .count()
    }
}

/// What a CTO answers when it is asked for a plan.
fn planned(asked: &Value) -> Value {
    let text = asked.to_string();
    if text.contains("to_the_operator") {
        let clear = text.contains("The operator: Make it three");
        let crew = if clear {
            vec!["Write a third line."]
        } else {
            vec![]
        };
        return json!({"notes": "", "to_the_operator": "A line is missing. Two or three?",
                      "the_crew_should": crew, "must_hold": ["There are three lines."],
                      "examples": []});
    }
    if text.contains("plan_or_questions") && text.contains("ASK ME") {
        let question = json!({"question": "Which one?", "suggestions": ["this", "that"]});
        return json!({"questions": [question], "summary": "", "tasks": []});
    }
    let task = |n: i32| {
        let part = json!({"file": "notes.txt", "name": format!("do {n}"), "gives": ""});
        json!({"title": format!("part {n}"), "parts": [part], "level": n})
    };
    json!({"questions": [], "summary": "Three parts.", "tasks": [task(1), task(2), task(3)]})
}

fn plain(socket: &TcpStream, body: &Value) -> io::Result<()> {
    answer(socket, "200 OK", body)
}

fn answer(mut socket: &TcpStream, status: &str, body: &Value) -> io::Result<()> {
    let body = body.to_string();
    write!(
        socket,
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\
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
        Page::among(base, model, |_| Vec::new())
    }

    /// With more in the environment, made for the folder of this test.
    fn among(
        base: &str,
        model: Option<&str>,
        more: impl FnOnce(&Path) -> Vec<(&'static str, OsString)>,
    ) -> Page {
        let dir = tempfile::tempdir().expect("tempdir");
        let place = long(dir.path());
        let root = place.join("subject");
        git(&place, &["init", "-q", "-b", "main", "subject"]);
        git(&root, &["config", "user.email", "test@example.invalid"]);
        git(&root, &["config", "user.name", "test"]);
        fs::write(root.join("notes.txt"), "one\n").expect("write");
        git(&root, &["add", "-A"]);
        git(&root, &["commit", "-qm", "first"]);

        let home = place.join("home");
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
            // Where the settings for models are kept, which are the owner's.
            .env("LOCALAPPDATA", dir.path().join("data"))
            .env("XDG_DATA_HOME", dir.path().join("data"))
            .envs(more(dir.path()))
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

    fn root(&self) -> PathBuf {
        self.home.with_file_name("subject")
    }

    /// What the page is told about a task's work, or the sentence why not.
    fn result(&self, task: i64) -> (u16, Value) {
        let answer = self
            .client
            .get(format!("{}/api/result/{task}", self.at.0))
            .header("Authorization", format!("Bearer {}", self.at.1))
            .send()
            .expect("answer");
        let status = answer.status().as_u16();
        let text = answer.text().expect("text");
        (status, serde_json::from_str(&text).unwrap_or(json!(text)))
    }

    fn models(&self) -> Value {
        self.ask("models")
    }

    fn ask(&self, what: &str) -> Value {
        let answer = self
            .client
            .get(format!("{}/api/{what}", self.at.0))
            .header("Authorization", format!("Bearer {}", self.at.1))
            .send()
            .expect("answer");
        serde_json::from_str(&answer.text().expect("text")).expect("json")
    }

    /// Waits for the end of a load, and answers with what went wrong.
    fn loaded(&self) -> Option<String> {
        wait("the end of the load", || {
            let status = self.told("status")?;
            (status["loading"].is_null()).then(|| status["trouble"].as_str().map(str::to_owned))
        })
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

    // Once more, just like that. The budget of tries is not in the way.
    page.do_press(&json!({"order": "continue", "task": id}));
    wait("another try", || (tries(&page) > before).then_some(()));
    wait("the same question", || {
        matches!(page.state(task), TaskState::AwaitingOrders { .. }).then_some(())
    });
    assert_eq!(page.over(), None);
    assert!(page.events().iter().any(|(_, e)| {
        matches!(e, Event::OperatorAnswered { answer, .. } if answer == "Try it again.")
    }));
    let before = tries(&page);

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

#[test]
fn the_page_loads_one_model_at_a_time_and_with_its_settings() {
    let (brain, base) = Brain::studio(&["another"], Mood::Thinks);
    let page = Page::with(&base, None);
    let listed = page.models();
    assert_eq!(listed["managed"], json!(true));
    let keys: Vec<&str> = listed["models"]
        .as_array()
        .expect("models")
        .iter()
        .map(|m| m["key"].as_str().expect("key"))
        .collect();
    assert_eq!(keys, [MODEL, "another", "too-big", "doubled"]);
    assert_eq!(
        listed["models"][1]["loaded"]["context_length"],
        json!(32000)
    );

    let keep = |settings: Value| {
        page.press(&json!({"order": "settings", "model": MODEL, "settings": settings}))
    };
    let wrong = keep(json!({"context_length": 99_999}));
    assert_eq!(
        wrong,
        (
            409,
            "The context length has to be from 2048 to 65536.".to_owned()
        )
    );
    let chosen = json!({"context_length": 20000, "longest_answer": 5000, "thinking": "off",
                        "temperature": 0.5, "top_k": 7});
    assert_eq!(keep(chosen.clone()).0, 204);
    assert_eq!(page.models()["models"][0]["settings"], chosen);

    // Loading makes room first, and nothing else begins until it is done.
    page.do_press(&json!({"order": "load", "model": MODEL}));
    assert_eq!(
        page.told("status").expect("status")["loading"],
        json!(MODEL)
    );
    for order in [
        json!({"order": "start"}),
        json!({"order": "load", "model": "another"}),
    ] {
        let (code, why) = page.press(&order);
        assert!(code == 409 && why.contains("still being loaded"), "{why}");
    }
    assert_eq!(page.loaded(), None);
    assert_eq!(brain.held(), [MODEL]);
    let order = json!({"model": MODEL, "parallel": 1, "context_length": 20000});
    assert_eq!(
        *brain.loads.lock().expect("lock"),
        *std::slice::from_ref(&order)
    );

    // The answers are made with the settings, and the log says so.
    let task = page.task("add a line");
    let stop = json!({"order": "stop", "task": task.born().get()});
    page.do_press(&json!({"order": "start"}));
    wait("thinking", || page.told("said"));
    let asked = brain.asked().pop().expect("a request");
    for (name, value) in [
        ("model", json!(MODEL)),
        ("max_tokens", json!(5000)),
        ("reasoning_effort", json!("none")),
        ("temperature", json!(0.5)),
        ("top_k", json!(7)),
    ] {
        assert_eq!(asked[name], value, "{name}");
    }
    assert!(asked.get("top_p").is_none());
    assert!(
        page.events()
            .iter()
            .any(|(_, e)| matches!(e, Event::Note { text }
        if text == "settings: longest answer 5000, thinking off, top k 7, temperature 0.5"))
    );
    for order in [
        json!({"order": "unload"}),
        json!({"order": "load", "model": "another"}),
    ] {
        let (code, why) = page.press(&order);
        assert!(code == 409 && why.contains("is running"), "{why}");
    }
    page.do_press(&stop);
    assert_eq!(page.over(), None);

    // Nothing is loaded: Start loads the one that worked last, with its settings.
    page.do_press(&json!({"order": "unload"}));
    assert_eq!(brain.held(), Vec::<String>::new());
    page.task("another line");
    page.do_press(&json!({"order": "start"}));
    wait("thinking", || page.told("said"));
    assert_eq!(brain.held(), [MODEL]);
    assert_eq!(*brain.loads.lock().expect("lock"), [order.clone(), order]);
    assert_eq!(brain.most.load(Ordering::SeqCst), 1);
}

/// Somebody loaded it for four jobs at a time, which takes the memory of four.
/// And a setting that was saved without loading again is not in force yet. Start
/// puts both right before it works.
#[test]
fn a_model_that_is_loaded_in_another_way_is_loaded_again_before_a_run() {
    let (brain, base) = Brain::studio(&[MODEL], Mood::Idles);
    let by_hand = json!({"model": MODEL, "context_length": 32000, "parallel": 4});
    brain.loads.lock().expect("lock").push(by_hand);
    let page = Page::with(&base, None);
    page.task("add a line");
    page.do_press(&json!({"order": "start"}));
    assert_eq!(page.over(), None);
    let loads = brain.loads.lock().expect("lock").clone();
    assert_eq!(loads[1..], [json!({"model": MODEL, "parallel": 1})]);
    assert_eq!(brain.held(), [MODEL]);
    assert_eq!(brain.most.load(Ordering::SeqCst), 1);

    page.do_press(&json!({"order": "settings", "model": MODEL,
                          "settings": {"context_length": 20000}}));
    page.task("add another line");
    page.do_press(&json!({"order": "start"}));
    assert_eq!(page.over(), None);
    let last = brain.loads.lock().expect("lock").last().cloned();
    assert_eq!(
        last,
        Some(json!({"model": MODEL, "parallel": 1, "context_length": 20000}))
    );

    // Taken back: the server still says 20000, and the page knows whose it is.
    page.do_press(&json!({"order": "settings", "model": MODEL, "settings": {}}));
    assert_eq!(page.models()["models"][0]["as_set"], json!(false));
    page.do_press(&json!({"order": "load", "model": MODEL}));
    assert_eq!(page.loaded(), None);
    assert_eq!(page.models()["models"][0]["as_set"], json!(true));
}

/// A terminal goes the same way: LM Studio would load the model by itself when
/// the first question names it, with whatever it thinks is right.
#[test]
fn a_run_in_a_terminal_loads_the_model_for_one_job_at_a_time() {
    let (brain, base) = Brain::studio(&[], Mood::Idles);
    let page = Page::with(&base, None);
    let run = |model: &str| {
        let task = page.task("add a line").born().get().to_string();
        let out = OsCommand::new(env!("CARGO_BIN_EXE_abcc"))
            .args(["run", "--task", &task, "--url", &base, "--model", model])
            .arg("--home")
            .arg(&page.home)
            .current_dir(page.root())
            .env("LOCALAPPDATA", page.home.with_file_name("data"))
            .env("XDG_DATA_HOME", page.home.with_file_name("data"))
            .stdin(Stdio::null())
            .output()
            .expect("abcc run");
        String::from_utf8_lossy(&out.stdout).into_owned() + &String::from_utf8_lossy(&out.stderr)
    };
    let said = run(MODEL);
    assert_eq!(
        *brain.loads.lock().expect("lock"),
        [json!({"model": MODEL, "parallel": 1})],
        "{said}"
    );
    let said = run("another");
    assert!(said.contains("LM Studio holds the-one"), "{said}");
    assert_eq!(brain.held(), [MODEL]);
}

/// `abcc serve --model` is where the page starts from, and no more than that.
#[test]
fn a_model_that_was_chosen_on_the_page_counts_more_than_the_command_line() {
    let (brain, base) = Brain::studio(&["another"], Mood::Idles);
    let page = Page::with(&base, Some(MODEL));
    page.task("add a line");
    page.do_press(&json!({"order": "start"}));
    let why = page.over().expect("a reason");
    assert!(why.contains("LM Studio holds another"), "{why}");
    assert_eq!(page.models()["last"], json!(null));

    page.do_press(&json!({"order": "load", "model": "another"}));
    assert_eq!(page.loaded(), None);
    page.do_press(&json!({"order": "start"}));
    assert_eq!(page.over(), None);
    assert!(brain.asked().iter().all(|a| a["model"] == "another"));
}

#[test]
fn a_model_that_cannot_be_loaded_says_why_and_leaves_nothing_behind() {
    let (brain, base) = Brain::studio(&["another"], Mood::Thinks);
    let page = Page::with(&base, None);
    page.do_press(&json!({"order": "load", "model": "too-big"}));
    let trouble = page.loaded().expect("a reason");
    assert_eq!(
        trouble,
        "LM Studio could not load The too-big: not enough memory"
    );
    assert_eq!(brain.held(), Vec::<String>::new());

    // Another program loads one at the same moment: two are never left alone.
    page.do_press(&json!({"order": "load", "model": "doubled"}));
    let trouble = page.loaded().expect("a reason");
    assert!(trouble.contains("there were two"), "{trouble}");
    assert_eq!(brain.held(), Vec::<String>::new());

    // Nothing worked so far, so there is nothing to load by itself.
    page.do_press(&json!({"order": "start"}));
    let trouble = page.over().expect("a reason");
    assert!(trouble.starts_with("No model is loaded."), "{trouble}");
}

// ---------------------------------------------------------------------------
// the result
// ---------------------------------------------------------------------------

/// A task whose one attempt added "two" to `notes.txt`, with a gate that
/// answered like this. Written straight into the log: no model has to run for it.
fn worked_on(page: &Page, tests: i32) -> (TaskId, i64) {
    added(page, "two", tests)
}

fn added(page: &Page, line: &str, tests: i32) -> (TaskId, i64) {
    let task = page.task("add a line");
    let text = format!("one\n{line}\n");
    let attempt = left(page, task, None, ("notes.txt", &text), tests);
    (task, attempt)
}

/// The same for a task that is there, which may have started from another's work.
fn left(
    page: &Page,
    task: TaskId,
    on: Option<TaskId>,
    (file, text): (&str, &str),
    tests: i32,
) -> i64 {
    let root = page.root();
    let repo = Repo::open(&root).expect("repo");
    let head = repo.head().expect("head");
    let mut store = page.log();
    let snap = |store: &mut Store, name: &str| {
        let git_ref = checkpoint_ref(name, task.born().get());
        let sha = repo.checkpoint(&git_ref, name).expect("checkpoint");
        let sha_text = sha.as_str().to_owned();
        let event = Event::CheckpointTaken {
            task,
            sha: sha_text.clone(),
            git_ref,
        };
        (store.append(event).expect("append").seq, sha_text)
    };
    let opened = if let Some(on) = on {
        let history = store.task_history(on).expect("history");
        let of_it = history.into_iter().rev().find_map(|l| match l.event {
            Event::CheckpointTaken { sha, git_ref, .. } => Some((sha, git_ref)),
            _ => None,
        });
        let (sha, git_ref) = of_it.expect("work");
        repo.restore(&Sha::parse(&sha).expect("sha"))
            .expect("restore");
        let event = Event::CheckpointTaken { task, sha, git_ref };
        store.append(event).expect("append").seq
    } else {
        snap(&mut store, "before").0
    };
    let unit = UnitId(0);
    store.apply(task, Step::Deploy { unit }).expect("deploy");
    let started = store
        .append(Event::AttemptStarted {
            task,
            unit,
            cause: Cause::Fresh,
            checkpoint_from: Some(CheckpointId::at(opened)),
        })
        .expect("attempt");
    let attempt = AttemptId::at(started.seq);
    store.apply(task, Step::Engage { attempt }).expect("engage");
    fs::write(root.join(file), text).expect("write");
    let (_, after) = snap(&mut store, "after");
    let _ = fs::remove_file(root.join(file));
    repo.restore(&head).expect("restore");
    for (rung, exit) in [("structural", 0), ("acceptance", tests)] {
        let outcome = Outcome::Measured(Measurement {
            rung: rung.to_owned(),
            sha: after.clone(),
            exit,
            counts: None,
            detail: format!("what {rung} said"),
        });
        store
            .append(Event::RungRecorded { attempt, outcome })
            .expect("rung");
    }
    store
        .append(Event::AttemptEnded {
            task,
            attempt,
            outcome: if tests == 0 {
                AttemptOutcome::Success
            } else {
                AttemptOutcome::Refused {
                    rung: "acceptance".to_owned(),
                    detail: "no".to_owned(),
                }
            },
        })
        .expect("ended");
    let end = if tests == 0 {
        Step::Accomplish { attempt }
    } else {
        let asked = store
            .append(Event::OperatorPrompted {
                task,
                attempt,
                question: "what now?".to_owned(),
            })
            .expect("question");
        let prompt = PromptId::at(asked.seq);
        Step::RequestOrders { attempt, prompt }
    };
    store.apply(task, end).expect("end");
    started.seq.get()
}

/// The folder by its full name, as the program says it. On Windows the one for
/// temporary files can come with a short one, like `RUNNER~1`.
fn long(path: &Path) -> PathBuf {
    let path = fs::canonicalize(path).expect("a folder");
    let text = path.display().to_string();
    text.strip_prefix(r"\\?\").map_or(path, PathBuf::from)
}

fn commits(root: &Path) -> Vec<String> {
    let out = OsCommand::new("git")
        .current_dir(root)
        .args(["log", "--format=%B%x00"])
        .output()
        .expect("git");
    String::from_utf8_lossy(&out.stdout)
        .split('\0')
        .map(|m| m.trim().to_owned())
        .filter(|m| !m.is_empty())
        .collect()
}

#[test]
fn the_operator_reads_the_work_and_accepts_it() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let (task, attempt) = worked_on(&page, 0);
    let id = task.born().get();

    let (status, result) = page.result(id);
    assert_eq!(status, 200, "{result}");
    assert_eq!(result["attempt"], json!(attempt));
    assert_eq!(result["despite"], json!(null));
    assert_eq!(result["accepted"], json!(null));
    assert_eq!(result["branch"], "main");
    assert_eq!(result["clean"], json!(true));
    assert_eq!(result["checks"][1]["detail"], "what acceptance said");
    assert_eq!(result["checks"][1]["before"], json!(false));
    let patch = result["patch"].as_str().expect("a patch");
    assert!(patch.contains("\n+two"), "{patch}");

    let accept = |attempt| json!({"order": "accept", "task": id, "attempt": attempt});
    let (status, why) = page.press(&accept(attempt + 1));
    assert_eq!(status, 409);
    assert!(why.contains("newer work"), "{why}");

    // Nothing of it is mixed with what the operator is working on.
    fs::write(page.root().join("notes.txt"), "mine\n").expect("write");
    assert_eq!(page.result(id).1["clean"], json!(false));
    let (status, why) = page.press(&accept(attempt));
    assert_eq!(status, 409);
    assert!(why.contains("uncommitted changes"), "{why}");
    fs::write(page.root().join("notes.txt"), "one\n").expect("write");

    page.do_press(&accept(attempt));
    // By lines: how they end is up to git's settings on this computer.
    let notes = fs::read_to_string(page.root().join("notes.txt")).expect("read");
    assert_eq!(notes.lines().collect::<Vec<_>>(), ["one", "two"]);
    assert_eq!(commits(&page.root()).len(), 2);
    assert!(commits(&page.root())[0].starts_with("add a line\n"));
    let after = page.result(id).1;
    assert_eq!(after["accepted"].as_str().map(str::len), Some(40));

    // It is done now, and there is no way back.
    for order in [
        accept(attempt),
        json!({"order": "redirect", "task": id, "prompt": "more"}),
        json!({"order": "stop", "task": id}),
    ] {
        let (status, why) = page.press(&order);
        assert_eq!(status, 409, "{order}");
        assert!(why.contains("on the branch already"), "{why}");
    }
    assert!(matches!(page.state(task), TaskState::Accomplished { .. }));
}

#[test]
fn work_that_did_not_pass_is_taken_only_when_the_operator_insists() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let (task, attempt) = worked_on(&page, 1);
    let id = task.born().get();
    let why = page.result(id).1["despite"].clone();
    assert!(
        why.as_str().is_some_and(|w| w.contains("acceptance")),
        "{why}"
    );

    let accept = json!({"order": "accept", "task": id, "attempt": attempt});
    let (status, why) = page.press(&accept);
    assert_eq!(status, 409);
    assert!(why.contains("Not every check passed"), "{why}");
    assert_eq!(commits(&page.root()).len(), 1);

    page.do_press(&json!({"order": "accept", "task": id, "attempt": attempt, "unchecked": true}));
    let made = &commits(&page.root())[0];
    assert!(made.contains("although not every check passed"), "{made}");
    assert!(matches!(
        page.state(task),
        TaskState::Aborted {
            reason: AbortReason::CompletedByOperator { .. },
            ..
        }
    ));
    assert!(page.events().iter().any(|(_, e)| {
        matches!(e, Event::ChangeLanded { despite: Some(why), rungs: 1, .. } if why.contains("acceptance"))
    }));
}

/// The crew says it is done, and the operator wants more. The next attempt has
/// their words and goes on from the work, and what passed before is no longer
/// what was asked for.
#[test]
fn finished_work_goes_back_with_the_operators_words() {
    let (brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let (task, attempt) = worked_on(&page, 0);
    let id = task.born().get();
    page.do_press(&json!({"order": "redirect", "task": id, "prompt": "and a third line"}));
    wait("the words to arrive", || {
        brain.was_told("and a third line").then_some(())
    });
    assert_eq!(page.over(), None);
    assert!(page.events().iter().any(|(_, e)| {
        matches!(e, Event::AttemptStarted { cause: Cause::Edit { of }, .. } if of.born().get() == attempt)
    }));
    assert!(
        matches!(page.state(task), TaskState::AwaitingOrders { .. }),
        "{:?}",
        page.state(task)
    );
    // The work is still there to look at, whole, and the old yes is void.
    let result = page.result(id).1;
    assert!(result["patch"].as_str().is_some_and(|p| p.contains("+two")));
    assert!(result["attempt"].as_i64().is_some_and(|a| a > attempt));
    let old = json!({"order": "accept", "task": id, "attempt": attempt, "unchecked": true});
    assert_eq!(page.press(&old).0, 409);
    assert_eq!(commits(&page.root()).len(), 1);
}

#[test]
fn finished_work_can_be_turned_down() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let (task, _) = worked_on(&page, 0);
    page.do_press(&json!({"order": "stop", "task": task.born().get()}));
    assert!(matches!(
        page.state(task),
        TaskState::Aborted {
            reason: AbortReason::Operator { .. },
            ..
        }
    ));
    assert_eq!(commits(&page.root()).len(), 1);
    let (status, why) = page.result(99_999);
    assert_eq!((status, why), (409, json!("There is no such task.")));
}

/// Two tasks began from the same state and changed the same place. The first is
/// accepted, and the page knows before anybody presses that the second does not
/// fit any more. Ordered again, it begins from what is there now.
#[test]
fn work_that_does_not_fit_any_more_is_ordered_again() {
    let (brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let (first, attempt) = added(&page, "two", 0);
    let (second, other) = added(&page, "three", 0);
    let id = second.born().get();
    page.log()
        .append(Event::TaskRated {
            task: second,
            level: 7,
            by: "you".to_owned(),
        })
        .expect("rated");
    assert_eq!(page.result(id).1["in_the_way"], json!([]));
    page.do_press(&json!({"order": "accept", "task": first.born().get(), "attempt": attempt}));
    assert_eq!(page.result(id).1["in_the_way"], json!(["notes.txt"]));
    let (status, why) = page.press(&json!({"order": "accept", "task": id, "attempt": other}));
    assert_eq!(status, 409);
    assert!(why.contains("does not fit any more: notes.txt"), "{why}");

    page.do_press(&json!({"order": "again", "task": id}));
    let TaskState::Aborted {
        reason: AbortReason::Superseded { by: new },
        ..
    } = page.state(second)
    else {
        panic!("{:?}", page.state(second));
    };
    wait("the new one to be worked on", || {
        brain.was_told("add a line").then_some(())
    });
    assert_eq!(page.over(), None);
    assert!(
        page.events()
            .iter()
            .any(|(_, e)| matches!(e, Event::TaskRated { task, level: 7, .. } if *task == new))
    );
    // It began from the first one's line, which is in the repository now.
    let began = page.events().into_iter().find_map(|(_, e)| match e {
        Event::CheckpointTaken { task, sha, .. } if task == new => Some(sha),
        _ => None,
    });
    let out = OsCommand::new("git")
        .current_dir(page.root())
        .args(["show", &format!("{}:notes.txt", began.expect("a start"))])
        .output()
        .expect("git");
    assert_eq!(String::from_utf8_lossy(&out.stdout), "one\ntwo\n");
    assert_eq!(page.press(&json!({"order": "again", "task": id})).0, 409);
}

/// Words that were sent back and not taken up yet are newer than the work.
#[test]
fn work_that_was_sent_back_is_not_accepted_in_its_old_state() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Thinks);
    let page = Page::open(&base);
    let busy = page.task("something else");
    page.do_press(&json!({"order": "start"}));
    page.goes_on(busy);
    let (task, attempt) = worked_on(&page, 0);
    let id = task.born().get();
    page.do_press(&json!({"order": "redirect", "task": id, "prompt": "and a third line"}));
    let (status, why) = page.press(&json!({"order": "accept", "task": id, "attempt": attempt}));
    assert_eq!(status, 409);
    assert!(why.contains("sent that work on"), "{why}");
    assert_eq!(commits(&page.root()).len(), 1);
}

/// A file of the operator's that git does not know can't be replaced by work that
/// adds one with the same name.
#[test]
fn a_file_of_the_operators_own_is_not_written_over() {
    const NAME: &str = "caf\u{e9}.txt";
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let task = page.task("a new file");
    let attempt = left(&page, task, None, (NAME, "the crew's\n"), 0);
    let id = task.born().get();
    let result = page.result(id).1;
    assert_eq!(result["untracked"], json!([]));
    assert!(result["patch"].to_string().contains(NAME), "{result}");

    let own = page.root().join(NAME);
    fs::write(&own, "mine\n").expect("write");
    assert_eq!(page.result(id).1["untracked"], json!([NAME]));
    let accept = json!({"order": "accept", "task": id, "attempt": attempt});
    let (status, why) = page.press(&accept);
    assert_eq!(status, 409);
    assert!(why.contains(NAME), "{why}");
    assert_eq!(fs::read_to_string(&own).expect("read"), "mine\n");
    fs::remove_file(&own).expect("remove");
    page.do_press(&accept);
    assert_eq!(fs::read_to_string(&own).expect("read").trim(), "the crew's");
}

// ---------------------------------------------------------------------------
// the talk about a stuck task
// ---------------------------------------------------------------------------

fn stuck(page: &Page, task: TaskId) -> bool {
    matches!(page.state(task), TaskState::AwaitingOrders { .. })
}

#[test]
fn the_cto_says_what_went_wrong_and_the_crew_waits_for_the_yes() {
    let (brain, base) = Brain::start(&[MODEL], Mood::Plans);
    let page = Page::open(&base);
    let (task, _) = worked_on(&page, 1);
    let other = page.task("something else");
    let id = task.born().get();
    let (status, why) =
        page.press(&json!({"order": "talk", "task": other.born().get(), "text": ""}));
    assert_eq!(status, 409);
    assert!(why.contains("not stuck"), "{why}");

    page.do_press(&json!({"order": "talk", "task": id, "text": ""}));
    hears(&page, "talk_answered");
    assert_eq!(page.over(), None);
    // It read what the crew had changed, and what the check said of it.
    assert!(brain.was_told("+two") && brain.was_told("what acceptance said"));
    // Nobody said that the crew should go on, with this task or with another.
    assert!(stuck(&page, task));
    assert_eq!(page.state(other), TaskState::Queued);
    let (status, why) = page.press(&json!({"order": "agree", "task": id}));
    assert_eq!(status, 409);
    assert!(why.contains("has not said"), "{why}");

    let key = format!("AKIA{}", "A1B2C3D4E5F6G7H8");
    let text = format!("Make it three, with {key}");
    page.do_press(&json!({"order": "talk", "task": id, "text": text}));
    let proposed = |e: &Event| matches!(e, Event::TalkAnswered { proposal, .. } if proposal.contains("- Write a third line."));
    wait("the proposal", || {
        page.events().iter().any(|(_, e)| proposed(e)).then_some(())
    });
    assert_eq!(page.over(), None);
    assert!(stuck(&page, task));

    page.do_press(&json!({"order": "agree", "task": id}));
    wait("the crew to hear it", || {
        let told = |a: &Value| {
            let text = a.to_string();
            text.contains("redirected this task") && text.contains("Write a third line.")
        };
        brain.asked().iter().any(told).then_some(())
    });
    assert_eq!(page.over(), None);
    assert_ne!(page.state(other), TaskState::Queued);
    let log = format!("{:?}", page.events());
    assert!(
        log.contains("Make it three") && !log.contains(&key),
        "{log}"
    );
}

/// A stuck task, and a check that looks for the line the crew has written.
fn to_close(page: &Page, line: &str) -> TaskId {
    let (task, _) = worked_on(page, 1);
    page.do_press(&json!({"order": "checks", "line": line}));
    page.do_press(&json!({"order": "close", "task": task.born().get()}));
    task
}

/// 2027-01-02: the CTO said three times that a task can be closed, and nothing
/// could close it. The checks decide, and nobody needs a model for that.
#[test]
fn a_task_that_is_done_is_closed_when_the_checks_agree() {
    let (brain, base) = Brain::start(&[], Mood::Thinks);
    let page = Page::open(&base);
    let other = page.task("something else");
    let (task, _) = worked_on(&page, 1);
    // Nothing of its order is left to do, so no model is needed for that either.
    let all = page.log().tasks().expect("tasks");
    let mission = all.iter().find(|t| t.id == task).expect("task").mission;
    let won = after(&page, mission, "won before", None);
    left(&page, won, None, ("other.txt", "x\n"), 0);
    let line = "echo '1 passed' && grep -q two notes.txt";
    page.do_press(&json!({"order": "checks", "line": line}));
    page.do_press(&json!({"order": "close", "task": task.born().get()}));
    assert_eq!(page.over(), None);
    let TaskState::Accomplished { attempt } = page.state(task) else {
        panic!("{:?}", page.state(task));
    };
    assert!(brain.asked().is_empty());
    assert_eq!(brain.most.load(Ordering::SeqCst), 0);
    // It is about this task, and nobody said that the crew should go on.
    assert_eq!(page.state(other), TaskState::Queued);

    // The work is that of the whole task, although this try changed nothing.
    let id = task.born().get();
    let result = page.result(id).1;
    assert_eq!(result["despite"], Value::Null, "{result}");
    assert!(result["patch"].as_str().expect("patch").contains("+two"));
    let attempt = attempt.born().get();
    page.do_press(&json!({"order": "accept", "task": id, "attempt": attempt}));
    assert_eq!(commits(&page.root()).len(), 2);
    let (status, why) = page.press(&json!({"order": "close", "task": id}));
    assert_eq!(status, 409);
    assert!(why.contains("not stuck"), "{why}");
}

#[test]
fn a_task_stays_open_when_the_checks_say_no() {
    let (brain, base) = Brain::start(&[], Mood::Thinks);
    let page = Page::open(&base);
    let task = to_close(&page, "echo it is wrong; exit 1");
    assert_eq!(page.over(), None);
    assert!(stuck(&page, task), "{:?}", page.state(task));
    assert!(brain.asked().is_empty());
    assert!(page.events().iter().any(
        |(_, e)| matches!(e, Event::AttemptEnded { outcome: AttemptOutcome::Refused { rung, .. }, .. } if rung == "acceptance")
    ));
}

/// The project had it all along, so there is nothing that a check could measure.
#[test]
fn a_task_that_had_nothing_to_change_is_closed_at_once() {
    let (_brain, base) = Brain::start(&[], Mood::Thinks);
    let page = Page::open(&base);
    let task = page.task("leave it as it is");
    left(&page, task, None, ("notes.txt", "one\n"), 1);
    page.do_press(&json!({"order": "close", "task": task.born().get()}));
    assert!(matches!(
        page.state(task),
        TaskState::Aborted {
            reason: AbortReason::CompletedByOperator { .. },
            ..
        }
    ));
}

/// It stands on the work of the task before it, which nobody has accepted yet. What
/// comes after it goes on from there and not from an empty project.
#[test]
fn closing_a_task_that_changed_nothing_keeps_what_it_stands_on() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let (first, _) = worked_on(&page, 0);
    let all = page.log().tasks().expect("tasks");
    let mission = all.iter().find(|t| t.id == first).expect("task").mission;
    let second = after(&page, mission, "nothing left to do", Some(first));
    left(&page, second, Some(first), ("notes.txt", "one\ntwo\n"), 1);
    let third = after(&page, mission, "the next part", Some(second));
    page.do_press(&json!({"order": "checks", "line": "echo '1 passed'"}));
    page.do_press(&json!({"order": "close", "task": second.born().get()}));
    let began = wait("the next one", || {
        page.events().into_iter().find_map(|(_, e)| match e {
            Event::WorktreeOpened { task, sha, .. } if task == third => Some(sha),
            _ => None,
        })
    });
    assert!(matches!(page.state(second), TaskState::Accomplished { .. }));
    let out = OsCommand::new("git")
        .current_dir(page.root())
        .args(["show", &format!("{began}:notes.txt")])
        .output()
        .expect("git");
    assert_eq!(String::from_utf8_lossy(&out.stdout), "one\ntwo\n");
    page.over();
}

/// The last task of an order is won like this, and then QA reads all of it.
#[test]
fn qa_reads_the_whole_order_after_its_last_task_is_closed() {
    let (brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let (first, _) = worked_on(&page, 0);
    let all = page.log().tasks().expect("tasks");
    let mission = all.iter().find(|t| t.id == first).expect("task").mission;
    let last = after(&page, mission, "the last part", Some(first));
    left(&page, last, Some(first), ("b.txt", "x\n"), 1);
    page.do_press(&json!({"order": "checks", "line": "echo '1 passed'"}));
    page.do_press(&json!({"order": "close", "task": last.born().get()}));
    wait("the report", || {
        let mut all = page.events().into_iter();
        all.find(|(_, e)| matches!(e, Event::WholeRead { task, .. } if *task == last))
    });
    assert_eq!(brain.times_told("An order is done"), 1);
}

/// The checks are the last thing there is, so a pause has nothing to stop.
#[test]
fn a_pause_does_not_lose_what_the_checks_said() {
    let (_brain, base) = Brain::start(&[], Mood::Thinks);
    let page = Page::open(&base);
    let task = to_close(&page, "sleep 2; echo '1 passed'");
    page.goes_on(task);
    page.do_press(&json!({"order": "pause", "task": task.born().get()}));
    assert_eq!(page.over(), None);
    let state = page.state(task);
    assert!(matches!(state, TaskState::Accomplished { .. }), "{state:?}");
}

/// The program can end before the checks run, or in the middle of them. Whoever goes
/// on after that gets the task closed, and not a crew that begins again.
#[test]
fn closing_goes_on_after_the_program_was_ended() {
    for in_the_middle in [false, true] {
        let (brain, base) = Brain::start(&[], Mood::Thinks);
        let page = Page::open(&base);
        let (task, of) = worked_on(&page, 1);
        let id = task.born().get();
        page.do_press(&json!({"order": "checks", "line": "echo '1 passed'"}));
        let mut store = page.log();
        let control = Control::Close;
        let checkpoint = CheckpointId::at(
            page.events()
                .into_iter()
                .rev()
                .find(|(_, e)| matches!(e, Event::CheckpointTaken { .. }))
                .expect("work")
                .0,
        );
        store.apply(task, Step::Hold { checkpoint }).expect("hold");
        store
            .append(Event::ControlRequested { task, control })
            .expect("close");
        if in_the_middle {
            let unit = UnitId(0);
            store.apply(task, Step::Resume { unit }).expect("resume");
            let of = AttemptId::at(Seq::new(of));
            let started = store.append(Event::AttemptStarted {
                task,
                unit,
                cause: Cause::Close { of },
                checkpoint_from: Some(checkpoint),
            });
            let attempt = AttemptId::at(started.expect("attempt").seq);
            store.apply(task, Step::Engage { attempt }).expect("engage");
            page.do_press(&json!({"order": "start"}));
        } else {
            page.do_press(&json!({"order": "continue", "task": id}));
        }
        wait("the end", || {
            matches!(page.state(task), TaskState::Accomplished { .. }).then_some(())
        });
        page.over();
        // Start looks for a model after that, for whatever else waits.
        assert!(!brain.was_told("add a line"));
    }
}

/// It would be won, and then nobody could accept it.
#[test]
fn work_that_does_not_fit_any_more_is_not_closed() {
    let (_brain, base) = Brain::start(&[], Mood::Thinks);
    let page = Page::open(&base);
    let (first, attempt) = added(&page, "two", 0);
    let (second, _) = added(&page, "three", 1);
    page.do_press(&json!({"order": "accept", "task": first.born().get(), "attempt": attempt}));
    let (status, why) = page.press(&json!({"order": "close", "task": second.born().get()}));
    assert_eq!(status, 409);
    assert!(why.contains("does not fit any more: notes.txt"), "{why}");
    assert!(stuck(&page, second));
}

/// What waited for the closed task goes on, like after any other that is won.
#[test]
fn the_rest_of_the_order_goes_on_after_a_task_is_closed() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    page.do_press(&json!({"order": "checks", "line": "echo '1 passed'"}));
    // Also when there was nothing to check.
    for line in ["one\ntwo\n", "one\n"] {
        let task = page.task("add a line");
        left(&page, task, None, ("notes.txt", line), 1);
        let all = page.log().tasks().expect("tasks");
        let mission = all.iter().find(|t| t.id == task).expect("task").mission;
        let next = after(&page, mission, "the next part", Some(task));
        page.do_press(&json!({"order": "close", "task": task.born().get()}));
        wait("the next one", || {
            (page.state(next) != TaskState::Queued).then_some(())
        });
        let state = page.state(task);
        assert_eq!(
            matches!(state, TaskState::Accomplished { .. }),
            line.contains("two"),
            "{state:?}"
        );
        page.over();
    }
}

#[test]
fn a_talk_is_left_while_the_cto_still_thinks() {
    let (brain, base) = Brain::start(&[MODEL], Mood::Thinks);
    let page = Page::open(&base);
    let (task, _) = worked_on(&page, 1);
    let id = task.born().get();
    page.do_press(&json!({"order": "talk", "task": id, "text": "Why?"}));
    wait("the CTO to think", || {
        brain.was_told("The operator: Why?").then_some(())
    });
    let (status, why) = page.press(&json!({"order": "talk", "task": id, "text": "And?"}));
    assert_eq!(status, 409);
    assert!(why.contains("still at work"), "{why}");
    page.do_press(&json!({"order": "leave", "task": id}));
    assert_eq!(page.over(), None);
    assert!(stuck(&page, task));
    hears(&page, "talk_closed");
    let answers = |e: &Event| matches!(e, Event::TalkAnswered { .. } | Event::TalkFailed { .. });
    assert!(!page.events().iter().any(|(_, e)| answers(e)));
}

/// What the operator types goes on the log in three places.
#[test]
fn a_key_in_the_words_for_a_stuck_task_stays_out_of_the_log() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let (task, _) = worked_on(&page, 1);
    let key = format!("AKIA{}", "A1B2C3D4E5F6G7H8");
    let prompt = format!("log in with {key}");
    page.do_press(&json!({"order": "redirect", "task": task.born().get(), "prompt": prompt}));
    let log = format!("{:?}", page.events());
    assert!(log.contains("log in with") && !log.contains(&key), "{log}");
}

// ---------------------------------------------------------------------------
// orders
// ---------------------------------------------------------------------------

/// The newest mission that has an order.
fn ordered(page: &Page) -> MissionId {
    let all = page.events();
    let given = all.iter().rev().find_map(|(_, e)| match e {
        Event::OrderGiven { mission, .. } => Some(*mission),
        _ => None,
    });
    given.expect("an order")
}

fn tasks_of(page: &Page, mission: MissionId) -> Vec<TaskId> {
    let rows = page.log().tasks().expect("tasks");
    let of_it = rows.into_iter().filter(|row| row.mission == mission);
    of_it.map(|row| row.id).collect()
}

fn hears(page: &Page, kind: &str) {
    wait(kind, || {
        let all = page.events();
        all.iter().any(|(_, e)| e.kind() == kind).then_some(())
    });
}

#[test]
fn an_order_is_planned_and_the_operator_agrees_to_it() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Plans);
    let page = Page::open(&base);
    let empty = json!({"order": "give", "text": " ", "plan": true});
    assert_eq!(page.press(&empty).0, 409);
    let key = format!("AKIA{}", "A1B2C3D4E5F6G7H8");
    let text = format!("ASK ME, then do it with {key}");
    page.do_press(&json!({"order": "give", "text": text, "plan": true}));
    hears(&page, "plan_asked");
    let log = format!("{:?}", page.events());
    assert!(log.contains("ASK ME") && !log.contains(&key), "{log}");
    let mission = ordered(&page);
    let id = mission.born().get();
    let (status, why) = page.press(&json!({"order": "begin", "mission": id}));
    assert_eq!(status, 409);
    assert!(why.contains("no plan"), "{why}");

    page.do_press(&json!({"order": "reply", "mission": id, "text": "Which one? That."}));
    hears(&page, "plan_made");
    assert!(tasks_of(&page, mission).is_empty());
    page.do_press(&json!({"order": "begin", "mission": id, "without": [1]}));
    let tasks = tasks_of(&page, mission);
    let rows = page.log().tasks().expect("tasks");
    let titles = rows.iter().map(|r| (r.title.as_str(), r.prompt.as_str()));
    assert_eq!(
        titles
            .map(|(title, prompt)| (title, prompt.lines().nth(2)))
            .collect::<Vec<_>>(),
        [
            ("part 1", Some("- notes.txt: do 1")),
            ("part 3", Some("- notes.txt: do 3"))
        ]
    );
    assert_eq!(page.log().before(tasks[1]).expect("before"), Some(tasks[0]));
    assert!(
        page.events().iter().any(
            |(_, e)| matches!(e, Event::TaskRated { task, level: 3, .. } if *task == tasks[1])
        )
    );
    // A second click puts nothing on the board twice.
    assert_eq!(page.press(&json!({"order": "begin", "mission": id})).0, 409);

    // The first is not done well, so the second does not begin.
    assert_eq!(page.over(), None);
    let first = page.state(tasks[0]);
    assert!(
        matches!(first, TaskState::AwaitingOrders { .. }),
        "{first:?}"
    );
    assert_eq!(page.state(tasks[1]), TaskState::Queued);
}

#[test]
fn an_order_is_dropped_while_the_cto_still_thinks() {
    let (brain, base) = Brain::start(&[MODEL], Mood::Thinks);
    let page = Page::open(&base);
    page.do_press(&json!({"order": "give", "text": "a lot", "plan": true}));
    wait("the CTO to think", || {
        brain
            .was_told("Look around in the repository")
            .then_some(())
    });
    let mission = ordered(&page).born().get();
    let (status, why) = page.press(&json!({"order": "reply", "mission": mission, "text": "x"}));
    assert_eq!(status, 409);
    assert!(why.contains("still at work"), "{why}");
    page.do_press(&json!({"order": "drop", "mission": mission}));
    assert_eq!(page.over(), None);
    let planned = |(_, e): &(Seq, Event)| e.kind().starts_with("plan_");
    assert!(!page.events().iter().any(planned));
    let begin = json!({"order": "begin", "mission": mission});
    assert_eq!(page.press(&begin).0, 409);
    assert!(page.log().tasks().expect("tasks").is_empty());
}

/// It is not worth a plan: one task with the operator's own words.
#[test]
fn an_order_can_go_to_the_crew_as_it_is() {
    let (brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    page.do_press(&json!({"order": "give", "text": "add a line\nat the end", "plan": false}));
    let rows = page.log().tasks().expect("tasks");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].title, "add a line");
    assert_eq!(rows[0].prompt, "add a line\nat the end");
    assert_eq!(page.over(), None);
    assert!(brain.was_told("at the end"));
    assert!(!brain.was_told("the planning unit"));
}

/// Nobody waits beside a model that is being loaded to give the order after it.
#[test]
fn an_order_that_comes_while_a_model_is_being_loaded_begins_after_it() {
    let (brain, base) = Brain::studio(&[], Mood::Idles);
    let page = Page::with(&base, None);
    let give = |text: &str| json!({"order": "give", "text": text, "plan": false});
    page.do_press(&json!({"order": "load", "model": MODEL}));
    page.do_press(&give("add a line"));
    assert!(brain.asked().is_empty());
    wait("the crew", || brain.was_told("add a line").then_some(()));
    assert_eq!(page.over(), None);
    assert_eq!(brain.held(), [MODEL]);
    assert_eq!(brain.most.load(Ordering::SeqCst), 1);

    // It could not be loaded: the order stays, and the reason is what is said.
    page.do_press(&json!({"order": "load", "model": "too-big"}));
    page.do_press(&give("add another line"));
    let trouble = page.loaded().expect("a reason");
    assert!(trouble.contains("not enough memory"), "{trouble}");
    thread::sleep(Duration::from_millis(300));
    assert!(!brain.was_told("add another line"));
}

/// Planning waits for the task that runs, and not for all of those behind it.
#[test]
fn an_order_is_planned_before_the_tasks_that_wait() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Plans);
    let page = Page::open(&base);
    let (first, second) = (page.task("first"), page.task("second"));
    page.do_press(&json!({"order": "start"}));
    page.goes_on(first);
    page.do_press(&json!({"order": "give", "text": "more", "plan": true}));
    assert_eq!(page.over(), None);
    let events = page.events();
    let at = |what: &str, is: &dyn Fn(&Event) -> bool| {
        let found = events.iter().find(|(_, e)| is(e));
        found.unwrap_or_else(|| panic!("no {what}")).0
    };
    let ended = at(
        "end",
        &|e| matches!(e, Event::AttemptEnded { task, .. } if *task == first),
    );
    let planned = at("plan", &|e| matches!(e, Event::PlanMade { .. }));
    let began = at(
        "start",
        &|e| matches!(e, Event::AttemptStarted { task, .. } if *task == second),
    );
    assert!(
        ended < planned && planned < began,
        "{ended} {planned} {began}"
    );
}

/// Two tasks of one order, both done, the second on top of the first.
fn two_parts(page: &Page) -> [(TaskId, i64); 2] {
    let mut store = page.log();
    let title = "Two new files".to_owned();
    let born = store.append(Event::MissionCreated { title });
    let mission = MissionId::at(born.expect("mission").seq);
    let text = "Two new files, please".to_owned();
    let given = Event::OrderGiven { mission, text };
    store.append(given).expect("order");
    let closed = Event::OrderClosed {
        mission,
        begun: true,
    };
    store.append(closed).expect("closed");
    let first = after(page, mission, "the first file", None);
    let one = left(page, first, None, ("a.txt", "a\n"), 0);
    let second = after(page, mission, "the second file", Some(first));
    let two = left(page, second, Some(first), ("b.txt", "b\n"), 0);
    [(first, one), (second, two)]
}

fn after(page: &Page, mission: MissionId, title: &str, on: Option<TaskId>) -> TaskId {
    let mut store = page.log();
    let event = Event::TaskCreated {
        mission,
        title: title.to_owned(),
        prompt: title.to_owned(),
    };
    let task = TaskId::at(store.append(event).expect("task").seq);
    if let Some(on) = on {
        store
            .append(Event::TaskDependsOn { task, on })
            .expect("edge");
    }
    task
}

#[test]
fn tasks_of_one_order_are_accepted_as_one_commit() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let [(first, _), (second, attempt)] = two_parts(&page);
    let (one, two) = (first.born().get(), second.born().get());

    let result = page.result(two).1;
    assert_eq!(result["parts"], json!([one, two]), "{result}");
    let patch = result["patch"].as_str().expect("patch");
    assert!(
        patch.contains("a.txt") && patch.contains("b.txt"),
        "{patch}"
    );
    assert_eq!(result["built_on"], json!(false));
    assert_eq!(page.result(one).1["built_on"], json!(true));
    // What the second was built on stays as it is.
    for order in [
        json!({"order": "redirect", "task": one, "prompt": "other"}),
        json!({"order": "stop", "task": one}),
        json!({"order": "discard", "task": one}),
        json!({"order": "again", "task": one}),
    ] {
        let (status, why) = page.press(&order);
        assert_eq!(status, 409, "{order}");
        assert!(why.contains("the second file"), "{why}");
    }

    page.do_press(&json!({"order": "accept", "task": two, "attempt": attempt}));
    let commits = commits(&page.root());
    assert_eq!(commits.len(), 2);
    assert!(
        commits[0].starts_with("Two new files\n\n- the first file\n- the second file\n"),
        "{}",
        commits[0]
    );
    assert!(page.root().join("a.txt").exists() && page.root().join("b.txt").exists());
    for id in [one, two] {
        assert!(page.result(id).1["accepted"].is_string());
        let discard = json!({"order": "discard", "task": id});
        assert_eq!(page.press(&discard).0, 409);
    }
}

#[test]
fn an_order_is_done_again_or_thrown_away_as_a_whole() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let [(first, _), (second, _)] = two_parts(&page);
    let mission = ordered(&page);
    let third = after(&page, mission, "the third file", Some(second));

    page.do_press(&json!({"order": "again", "task": second.born().get()}));
    assert_eq!(page.over(), None);
    let new = tasks_of(&page, mission);
    let [.., one, two] = new[..] else {
        panic!("{new:?}")
    };
    for (old, new) in [(first, one), (second, two)] {
        let TaskState::Aborted {
            reason: AbortReason::Superseded { by },
            ..
        } = page.state(old)
        else {
            panic!("{old}")
        };
        assert_eq!(by, new);
    }
    assert_eq!(page.log().before(two).expect("before"), Some(one));
    // What was to come after the old second comes after the new one.
    assert_eq!(page.state(third), TaskState::Queued);
    assert_eq!(page.log().base(third).expect("base"), Base::Waits(two));
    // Nor does a run in the terminal begin with it.
    let alone = Invocation {
        repo: Some(page.root()),
        home: Some(page.home.clone()),
        command: Command::Run(Box::new(Run {
            task: Some(TaskRef(third.born().get())),
            model: Some(MODEL.to_owned()),
            base_url: Some(base),
            ..Run::default()
        })),
    };
    let refused = abcc::dispatch(&alone, &mut Vec::new()).expect_err("too early");
    assert!(refused.to_string().contains("goes on from"), "{refused}");

    page.do_press(&json!({"order": "discard", "task": one.born().get()}));
    for task in [one, two, third] {
        let state = page.state(task);
        assert!(matches!(state, TaskState::Aborted { .. }), "{state:?}");
    }
}

/// What decides is the operator's own line, when there is one.
#[test]
fn a_typed_in_check_decides_about_the_work() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Runs("echo two >> notes.txt"));
    let page = Page::open(&base);
    assert_eq!(page.ask("checks"), json!({"commands": [], "typed": null}));
    let line = "echo '1 passed' && grep -q two notes.txt";
    page.do_press(&json!({"order": "checks", "line": line}));
    assert_eq!(
        page.ask("checks"),
        json!({"commands": [line], "typed": line})
    );

    let works = |title: &str| {
        let task = page.task(title);
        page.do_press(&json!({"order": "start"}));
        let asked = wait("a question", || {
            page.events()
                .into_iter()
                .rev()
                .find_map(|(seq, e)| match e {
                    Event::PermissionAsked { task: of, .. } if of == task => Some(seq),
                    _ => None,
                })
        });
        page.do_press(&json!({"order": "answer", "asked": asked.get(), "allowed": true}));
        assert_eq!(page.over(), None);
        page.state(task)
    };
    let won = works("add a line");
    assert!(matches!(won, TaskState::Accomplished { .. }), "{won:?}");

    page.do_press(&json!({"order": "checks", "line": "echo no; exit 1"}));
    let lost = works("add another line");
    assert!(!matches!(lost, TaskState::Accomplished { .. }), "{lost:?}");

    page.do_press(&json!({"order": "checks", "line": " "}));
    assert_eq!(page.ask("checks"), json!({"commands": [], "typed": null}));
}

/// Finding a project by looking instead of typing where it is.
#[test]
fn the_page_looks_through_the_folders() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    let look = |path: &str| {
        let answer = page
            .client
            .post(format!("{}/api/folders", page.at.0))
            .header("Authorization", format!("Bearer {}", page.at.1))
            .body(json!({ "path": path }).to_string())
            .send()
            .expect("answer");
        (answer.status().as_u16(), answer.text().expect("text"))
    };
    let root = page.root().display().to_string();
    let beside = page.root().parent().expect("folder").to_path_buf();
    std::fs::create_dir(beside.join(".secret")).expect("folder");
    std::fs::create_dir(beside.join("empty")).expect("folder");

    let (status, list) = look(&beside.display().to_string());
    assert_eq!(status, 200, "{list}");
    let list: Value = serde_json::from_str(&list).expect("json");
    assert_eq!(list["at"], json!(beside.display().to_string()));
    let of = |path: &str| {
        let all = list["folders"].as_array().expect("folders");
        all.iter().find(|f| f["path"] == json!(path)).cloned()
    };
    assert_eq!(of(&root).expect("the project")["project"], json!(true));
    let empty = beside.join("empty").display().to_string();
    assert_eq!(of(&empty).expect("the empty one")["project"], json!(false));
    assert!(!list.to_string().contains(".secret"));

    let (status, why) = look(&beside.join("nowhere").display().to_string());
    assert_eq!(status, 409);
    assert!(why.contains("There is no folder"), "{why}");
    assert_eq!(look("relative").0, 409);
    // The top of the computer: something to begin with.
    let (status, top) = look("");
    assert_eq!(status, 200);
    let top: Value = serde_json::from_str(&top).expect("json");
    assert_eq!(top["up"], Value::Null);
    assert_ne!(top["folders"], json!([]));
}

/// A new project from the page: made, opened, with its own log, and remembered.
#[test]
fn the_page_makes_a_project_and_turns_to_it() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let page = Page::open(&base);
    page.task("in the first one");
    let beside = page.root().parent().expect("folder").to_path_buf();
    let projects = page.ask("projects");
    assert_eq!(projects["at"], json!(page.root().display().to_string()));
    assert_eq!(projects["folder"], json!(beside.display().to_string()));

    let turn = |body: &Value| {
        let answer = page
            .client
            .post(format!("{}/api/projects", page.at.0))
            .header("Authorization", format!("Bearer {}", page.at.1))
            .body(body.to_string())
            .send()
            .expect("answer");
        (answer.status().as_u16(), answer.text().expect("text"))
    };
    let new = |name: &str| json!({"new": {"folder": beside, "name": name, "kind": "js"}});
    let (status, why) = turn(&new("subject"));
    assert_eq!(status, 409);
    if why.starts_with("This needs") {
        return;
    }
    assert!(why.contains("there already"), "{why}");
    let (status, why) = turn(&new("fresh"));
    assert_eq!((status, why.as_str()), (204, ""));
    let about = page.ask("about");
    assert_eq!(
        (&about["repo"], &about["head"]),
        (&json!("fresh"), &json!(0))
    );
    assert_eq!(page.ask("checks")["commands"], json!(["npm test"]));
    let first = page.root().display().to_string();
    assert_eq!(page.ask("projects")["known"], json!([first]));

    let (status, why) = turn(&json!({"open": {"path": beside}}));
    assert_eq!(status, 409);
    assert!(why.contains("no git repository"), "{why}");
    assert_eq!(turn(&json!({"open": {"path": page.root()}})).0, 204);
    assert!(page.ask("about")["head"].as_i64() > Some(0), "its own log");
}
