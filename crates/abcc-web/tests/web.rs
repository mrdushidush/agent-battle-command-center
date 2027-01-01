//! The web edge against a real socket: who gets in, and what they read.

use std::io::{BufRead, BufReader};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use abcc_core::event::{Event, Logged};
use abcc_store::Store;
use abcc_web::{Config, Crew, Live, Order, Piece, Status, bind, key, link, serve};
use reqwest::blocking::{Client, RequestBuilder, Response};
use tempfile::TempDir;

const KEY: &str = "a-key-for-tests";

/// Writes the orders down, and refuses to stop anything.
#[derive(Default)]
struct Clerk(Mutex<Vec<Order>>);

impl Crew for Clerk {
    fn order(&self, order: Order) -> Result<(), String> {
        let refused = matches!(order, Order::Stop { .. });
        self.0.lock().expect("lock").push(order);
        if refused {
            Err("nothing to stop".to_owned())
        } else {
            Ok(())
        }
    }

    fn result(&self, task: i64) -> Result<serde_json::Value, String> {
        match task {
            7 => Ok(serde_json::json!({ "task": 7 })),
            _ => Err("There is no such task.".to_owned()),
        }
    }

    fn models(&self) -> Result<serde_json::Value, String> {
        Ok(serde_json::json!({ "managed": false }))
    }
}

struct Server {
    home: TempDir,
    live: Arc<Live>,
    clerk: Arc<Clerk>,
    port: u16,
    client: Client,
}

impl Server {
    fn start() -> Server {
        let home = tempfile::tempdir().expect("home");
        let log = home.path().join("log.sqlite");
        let listener = bind(0).expect("a free port");
        let port = listener.local_addr().expect("address").port();
        let (live, clerk) = (Arc::<Live>::default(), Arc::<Clerk>::default());
        let config = Config {
            log,
            repo: "demo".to_owned(),
            version: "0.0.0".to_owned(),
            key: KEY.to_owned(),
            live: Arc::clone(&live),
            crew: Arc::clone(&clerk) as Arc<dyn Crew>,
        };
        thread::spawn(move || serve(listener, config));
        Server {
            home,
            live,
            clerk,
            port,
            client: Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
                .expect("client"),
        }
    }

    fn note(&self, text: &str) {
        Store::open(&self.home.path().join("log.sqlite"))
            .expect("log")
            .append(Event::Note {
                text: text.to_owned(),
            })
            .expect("append");
    }

    fn get(&self, path: &str) -> RequestBuilder {
        self.client
            .get(format!("http://127.0.0.1:{}{path}", self.port))
    }

    fn with_key(&self, path: &str) -> RequestBuilder {
        self.get(path)
            .header("Authorization", format!("Bearer {KEY}"))
    }

    fn follow(&self, since: i64) -> Lines {
        let response = self
            .with_key(&format!("/api/events/{since}"))
            .send()
            .expect("stream");
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["content-type"], "text/event-stream");
        Lines(BufReader::new(response))
    }
}

struct Lines(BufReader<Response>);

impl Lines {
    /// The next block of the log: no heartbeat, and nothing that is only true now.
    fn next(&mut self) -> String {
        loop {
            let block = self.any();
            if !["status", "turn", "said"].contains(&name(&block)) {
                return block;
            }
        }
    }

    /// The next block that is not a heartbeat.
    fn any(&mut self) -> String {
        let mut block = String::new();
        loop {
            let mut line = String::new();
            assert!(self.0.read_line(&mut line).expect("read") > 0, "ended");
            if line != "\n" {
                block.push_str(&line);
            } else if block.trim() == ":" {
                block.clear();
            } else {
                return block;
            }
        }
    }

    /// The next event of the log, checked against the `id` line above it.
    fn event(&mut self) -> (i64, String) {
        let block = self.next();
        let (id, data) = block.trim_end().split_once("\ndata: ").expect("two lines");
        let logged: Logged = serde_json::from_str(data).expect("an event");
        assert_eq!(id, format!("id: {}", logged.seq));
        let Event::Note { text } = logged.event else {
            panic!("not a note: {data}");
        };
        (logged.seq.get(), text)
    }
}

fn name(block: &str) -> &str {
    block
        .strip_prefix("event: ")
        .and_then(|rest| rest.lines().next())
        .unwrap_or_default()
}

#[test]
fn a_page_reads_the_past_and_then_what_happens() {
    let server = Server::start();
    server.note("one");
    server.note("two\nlines");
    let mut stream = server.follow(0);
    assert_eq!(stream.event(), (1, "one".to_owned()));
    assert_eq!(stream.event(), (2, "two\nlines".to_owned()));
    assert_eq!(stream.next(), "event: live\ndata: 2\n");
    server.note("three");
    assert_eq!(stream.event(), (3, "three".to_owned()));
}

#[test]
fn a_page_that_comes_back_gets_only_what_it_missed() {
    let server = Server::start();
    for n in 1..=600 {
        server.note(&n.to_string());
    }
    let mut stream = server.follow(1);
    for n in 2..=600 {
        assert_eq!(stream.event(), (n, n.to_string()));
    }
    assert_eq!(stream.next(), "event: live\ndata: 600\n");
    // and one that is up to date hears that at once
    assert_eq!(server.follow(600).next(), "event: live\ndata: 600\n");
}

#[test]
fn an_empty_log_is_live_and_not_an_error() {
    let server = Server::start();
    assert_eq!(server.follow(0).next(), "event: live\ndata: 0\n");
}

#[test]
fn data_needs_the_key() {
    let server = Server::start();
    server.note("secret");
    for path in ["/api/about", "/api/events/0"] {
        assert_eq!(server.get(path).send().expect("answer").status(), 401);
        for wrong in [
            "Bearer ",
            "Bearer a-key-for-test",
            "Bearer a-key-for-testX",
            KEY,
        ] {
            let answer = server.get(path).header("Authorization", wrong).send();
            assert_eq!(answer.expect("answer").status(), 401, "{path} {wrong:?}");
        }
    }
    let about = server.with_key("/api/about").send().expect("answer");
    assert_eq!(
        about.text().expect("text"),
        r#"{"head":1,"repo":"demo","version":"0.0.0"}"#
    );
}

#[test]
fn another_web_page_gets_nothing_even_with_the_key() {
    let server = Server::start();
    let port = server.port;
    let from = |name: &str, value: &str| {
        let answer = server.with_key("/api/about").header(name, value).send();
        answer.expect("answer").status().as_u16()
    };
    assert_eq!(from("Origin", "https://example.com"), 403);
    assert_eq!(from("Origin", "null"), 403);
    // another program on this machine, at its own port
    assert_eq!(from("Origin", "http://127.0.0.1:5173"), 403);
    assert_eq!(from("Origin", &format!("http://127.0.0.1:{port}")), 200);
    assert_eq!(from("Origin", &format!("http://localhost:{port}")), 200);
    // DNS rebinding: the right address under a stranger's name
    assert_eq!(from("Host", &format!("example.com:{port}")), 403);
    assert_eq!(from("Host", &format!("localhost:{port}")), 200);
}

#[test]
fn the_page_is_served_with_a_strict_policy_and_without_a_key() {
    let server = Server::start();
    for (path, kind) in [
        ("/", "text/html; charset=utf-8"),
        ("/log", "text/html; charset=utf-8"),
        ("/log.js", "text/javascript; charset=utf-8"),
        ("/log.css", "text/css; charset=utf-8"),
    ] {
        let answer = server.get(path).send().expect("answer");
        assert_eq!(answer.status(), 200);
        assert_eq!(answer.headers()["content-type"], kind);
        let policy = answer.headers()["content-security-policy"].to_str();
        assert!(policy.expect("text").starts_with("default-src 'self';"));
    }
    assert_eq!(server.get("/nothing").send().expect("answer").status(), 404);
}

#[test]
fn a_key_is_made_once_and_a_broken_one_is_replaced() {
    let home = tempfile::tempdir().expect("home");
    let path = home.path().join("web.key");
    let first = key::load_or_create(&path).expect("key");
    assert_eq!(first.len(), 64);
    assert_eq!(key::load_or_create(&path).expect("key"), first);
    std::fs::write(&path, &first[..20]).expect("write");
    let second = key::load_or_create(&path).expect("key");
    assert_eq!(second.len(), 64);
    assert_ne!(second, first);
    assert_eq!(link(4620, "abc"), "http://127.0.0.1:4620/#key=abc");
}

#[test]
fn a_page_hears_what_is_going_on_now_and_one_that_comes_later_hears_it_from_the_start() {
    let server = Server::start();
    let mut early = server.follow(0);
    assert_eq!(
        early.any(),
        "event: status\ndata: {\"running\":false,\"trouble\":null,\"loading\":null}\n"
    );
    assert_eq!(early.any(), "event: turn\ndata: 0\n");
    assert_eq!(name(&early.any()), "live");

    server.live.status(Status {
        running: true,
        trouble: None,
        ..Status::default()
    });
    assert_eq!(
        early.any(),
        "event: status\ndata: {\"running\":true,\"trouble\":null,\"loading\":null}\n"
    );
    server.live.turn();
    for text in ["Let me ", "look.\n\nAt it"] {
        server.live.say(Piece::Thinking {
            text: text.to_owned(),
        });
    }
    server.live.say(Piece::Call {
        tool: "bash".to_owned(),
        arguments: "{}".to_owned(),
    });

    let mut late = server.follow(0);
    assert_eq!(name(&late.any()), "status");
    assert_eq!(late.any(), "event: turn\ndata: 1\n");
    assert_eq!(
        late.any(),
        "event: said\ndata: [{\"kind\":\"thinking\",\"text\":\"Let me look.\\n\\nAt it\"},\
         {\"kind\":\"call\",\"tool\":\"bash\",\"arguments\":\"{}\"}]\n"
    );
}

#[test]
fn a_button_reaches_the_crew_and_its_refusal_reaches_the_page() {
    let server = Server::start();
    let press = |body: &str| {
        server
            .client
            .post(format!("http://127.0.0.1:{}/api/order", server.port))
            .header("Authorization", format!("Bearer {KEY}"))
            .body(body.to_owned())
    };
    let sent = |request: RequestBuilder| {
        let answer = request.send().expect("answer");
        (answer.status().as_u16(), answer.text().expect("text"))
    };

    assert_eq!(sent(press(r#"{"order":"start"}"#)).0, 204);
    assert_eq!(
        sent(press(
            r#"{"order":"redirect","task":3,"prompt":"use a map"}"#
        ))
        .0,
        204
    );
    assert_eq!(
        sent(press(r#"{"order":"stop","task":3}"#)),
        (409, "nothing to stop".to_owned())
    );
    assert_eq!(sent(press(r#"{"order":"launch"}"#)).0, 400);
    assert_eq!(sent(press("")).0, 400);

    // Nobody else's page, and nobody without the key.
    let foreign = press(r#"{"order":"start"}"#).header("Origin", "https://example.test");
    assert_eq!(sent(foreign).0, 403);
    let keyless = server
        .client
        .post(format!("http://127.0.0.1:{}/api/order", server.port))
        .body(r#"{"order":"start"}"#);
    assert_eq!(sent(keyless).0, 401);

    assert_eq!(
        *server.clerk.0.lock().expect("lock"),
        [
            Order::Start,
            Order::Redirect {
                task: 3,
                prompt: "use a map".to_owned()
            },
            Order::Stop { task: 3 },
        ]
    );
}
