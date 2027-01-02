//! Reviews of finished work, by a Grok and a Claude that only pretend.
//!
//! The pretend Grok is a script that is first on the path of the program under
//! test, and the pretend Claude a server on this computer, so nothing leaves it.

use std::fmt::Write as _;
use std::net::Shutdown;
use std::sync::mpsc::{self, Receiver};

use super::*;

/// The folder with the pretend Grok in it: what it says, and what it was given.
struct Grok(PathBuf);

#[cfg(windows)]
const SCRIPT: (&str, &str) = (
    "grok.cmd",
    "@echo off\r\n\
     :next\r\n\
     if \"%~1\"==\"\" goto say\r\n\
     if \"%~1\"==\"--prompt-file\" copy /y \"%~2\" \"%~dp0read.txt\" >nul\r\n\
     shift /1\r\n\
     goto next\r\n\
     :say\r\n\
     echo once>>\"%~dp0times.txt\"\r\n\
     if exist \"%~dp0slow.txt\" ping -n 30 127.0.0.1 >nul\r\n\
     type \"%~dp0answer.json\"\r\n",
);
#[cfg(not(windows))]
const SCRIPT: (&str, &str) = (
    "grok",
    "#!/bin/sh\n\
     here=$(dirname \"$0\")\n\
     while [ $# -gt 0 ]; do\n\
     if [ \"$1\" = --prompt-file ]; then cp \"$2\" \"$here/read.txt\"; fi\n\
     shift\n\
     done\n\
     echo once >> \"$here/times.txt\"\n\
     if [ -e \"$here/slow.txt\" ]; then sleep 30; fi\n\
     cat \"$here/answer.json\"\n",
);

impl Grok {
    /// A page whose path begins with this Grok, and nobody is set to review.
    fn beside(base: &str) -> (Grok, Page) {
        let mut grok = None;
        let page = Page::among(base, Some(MODEL), |dir| {
            let bin = dir.join("bin");
            fs::create_dir(&bin).expect("folder");
            let program = bin.join(SCRIPT.0);
            fs::write(&program, SCRIPT.1).expect("script");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt as _;
                fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).expect("mode");
            }
            let path = std::env::var_os("PATH").unwrap_or_default();
            let all = std::iter::once(bin.clone()).chain(std::env::split_paths(&path));
            let path = std::env::join_paths(all).expect("path");
            grok = Some(Grok(bin));
            vec![
                ("PATH", path),
                // Where the real one keeps its sign-in.
                ("USERPROFILE", dir.as_os_str().to_owned()),
                ("HOME", dir.as_os_str().to_owned()),
            ]
        });
        (grok.expect("made"), page)
    }

    fn says(&self, review: &Value) {
        let said = json!({"text": review.to_string(), "is_error": false,
                          "usage": {"input_tokens": 200, "cache_read_input_tokens": 1000,
                                    "output_tokens": 80}});
        self.says_just(&said.to_string());
    }

    fn says_just(&self, text: &str) {
        fs::write(self.0.join("answer.json"), text).expect("answer");
    }

    fn is_slow(&self) {
        fs::write(self.0.join("slow.txt"), "").expect("slow");
    }

    fn was_given(&self) -> String {
        fs::read_to_string(self.0.join("read.txt")).unwrap_or_default()
    }

    fn times(&self) -> usize {
        fs::read_to_string(self.0.join("times.txt")).map_or(0, |t| t.lines().count())
    }
}

fn finding(serious: bool) -> Value {
    json!({"place": "notes.txt:2", "serious": serious, "problem": "The second line is no number",
           "shows": "Somebody adds the lines up and gets an error."})
}

fn pick(page: &Page, who: &str) {
    page.do_press(&json!({"order": "reviewer", "setting": {"who": who}}));
}

/// The answer to a review, as soon as it is on the log.
fn read(page: &Page) -> Event {
    wait("the end of the review", || {
        page.events()
            .into_iter()
            .map(|(_, e)| e)
            .find(|e| matches!(e, Event::ReviewMade { .. } | Event::ReviewFailed { .. }))
    })
}

/// Waits until nobody reads any more.
fn quiet(page: &Page) {
    wait("the end of all reviews", || {
        (page.told("status")?["reviewing"] == json!([])).then_some(())
    });
}

pub(super) fn kinds(page: &Page, kind: &str) -> usize {
    let events = page.events();
    events.iter().filter(|(_, e)| e.kind() == kind).count()
}

/// Presses Yes on every command that waits for an answer, until `done`.
pub(super) fn allow_until(page: &Page, what: &str, done: impl Fn(&[(Seq, Event)]) -> bool) {
    wait(what, || {
        let events = page.events();
        let answered = |seq: Seq| {
            events
                .iter()
                .any(|(_, e)| matches!(e, Event::PermissionAnswered { asked, .. } if *asked == seq))
        };
        for (seq, event) in &events {
            if matches!(event, Event::PermissionAsked { .. }) && !answered(*seq) {
                // The run may have ended with the question in this moment.
                page.press(&json!({"order": "answer", "asked": seq.get(), "allowed": true}));
            }
        }
        done(&events).then_some(())
    });
}

/// The whole way: the crew wins, Grok finds something serious, the crew gets it
/// back with those words, wins again, and then it is the operator's turn.
#[test]
fn a_serious_finding_sends_the_work_back_once() {
    let (brain, base) = Brain::start(&[MODEL], Mood::Runs("echo two >> notes.txt"));
    let (grok, page) = Grok::beside(&base);
    grok.says(&json!({"verdict": "Nearly.", "findings": [finding(false), finding(true)]}));
    page.do_press(&json!({"order": "checks", "line": "echo '1 passed' && grep -q two notes.txt"}));
    assert_eq!(page.ask("reviewer")["who"], "nobody");
    assert_eq!(page.ask("reviewer")["grok"]["installed"], json!(true));
    pick(&page, "grok");
    assert_eq!(page.ask("reviewer")["who"], "grok");

    let task = page.task("add a line");
    page.do_press(&json!({"order": "start"}));
    let won = |events: &[(Seq, Event)]| {
        let ends = events.iter().filter(|(_, e)| {
            matches!(
                e,
                Event::AttemptEnded {
                    outcome: AttemptOutcome::Success,
                    ..
                }
            )
        });
        ends.count()
    };
    allow_until(&page, "a second win", |events| won(events) == 2);
    assert_eq!(page.over(), None);
    quiet(&page);

    assert!(matches!(page.state(task), TaskState::Accomplished { .. }));
    assert_eq!(grok.times(), 1, "one review for an order");
    assert_eq!(kinds(&page, "sent_back"), 1);
    assert!(brain.was_told("The second line is no number"));
    let given = grok.was_given();
    for words in ["add a line", "+two", "1 of 1 tests passed"] {
        assert!(given.contains(words), "{words} in {given}");
    }
    let events = page.events();
    let causes: Vec<_> = events
        .iter()
        .filter_map(|(_, e)| match e {
            Event::AttemptStarted { cause, .. } => Some(cause),
            _ => None,
        })
        .collect();
    assert!(
        matches!(causes[..], [Cause::Fresh, Cause::Review { .. }]),
        "{causes:?}"
    );
    let Event::ReviewMade {
        by,
        findings,
        spent,
        ..
    } = read(&page)
    else {
        panic!("no review");
    };
    assert_eq!(by, "Grok");
    assert!(findings[0].serious, "the serious one is first");
    assert_eq!((spent.tokens_in, spent.micro_dollars), (Some(1200), None));

    // What was won in the end is what the operator gets to accept.
    let result = page.result(task.born().get()).1;
    assert_eq!(result["despite"], json!(null));
    let accept =
        json!({"order": "accept", "task": task.born().get(), "attempt": result["attempt"]});
    page.do_press(&accept);
    let notes = fs::read_to_string(page.root().join("notes.txt")).expect("read");
    assert_eq!(notes.lines().filter(|l| l.trim() == "two").count(), 2);
}

/// Small things are for the operator to read. They send nothing back.
#[test]
fn small_findings_stay_with_the_operator() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let (grok, page) = Grok::beside(&base);
    let (task, attempt) = worked_on(&page, 0);
    let review = json!({"order": "review", "task": task.born().get()});
    let (status, why) = page.press(&review);
    assert_eq!(status, 409);
    assert!(why.contains("Pick a reviewer"), "{why}");

    grok.says(&json!({"verdict": "It does what it should.", "findings": [finding(false)]}));
    pick(&page, "grok");
    page.do_press(&review);
    assert!(matches!(read(&page), Event::ReviewMade { .. }));
    quiet(&page);
    assert_eq!(kinds(&page, "sent_back"), 0);
    assert!(matches!(page.state(task), TaskState::Accomplished { .. }));

    // By hand as often as somebody likes, until it is on the branch.
    page.do_press(&review);
    quiet(&page);
    assert_eq!(kinds(&page, "review_made"), 2);
    page.do_press(&json!({"order": "accept", "task": task.born().get(), "attempt": attempt}));
    let (status, why) = page.press(&review);
    assert_eq!(status, 409);
    assert!(why.contains("on the branch already"), "{why}");
}

/// Two parts of an order are read as one, from the last of them on.
#[test]
fn an_order_is_read_as_a_whole() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let (grok, page) = Grok::beside(&base);
    grok.says(&json!({"verdict": "Good.", "findings": []}));
    pick(&page, "grok");
    let [(one, _), (two, _)] = two_parts(&page);
    let (status, why) = page.press(&json!({"order": "review", "task": one.born().get()}));
    assert_eq!(status, 409, "{why}");
    page.do_press(&json!({"order": "review", "task": two.born().get()}));
    let Event::ReviewMade { findings, .. } = read(&page) else {
        panic!("no review");
    };
    assert!(findings.is_empty());
    let given = grok.was_given();
    for words in ["Two new files, please", "the first file", "a.txt", "b.txt"] {
        assert!(given.contains(words), "{words} in {given}");
    }
}

/// The first part of an order is good and the second still to come. A review of
/// the first would be the only one the order ever gets.
#[test]
fn half_an_order_is_not_read() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let (grok, page) = Grok::beside(&base);
    pick(&page, "grok");
    let mut store = page.log();
    let title = "Two new files".to_owned();
    let born = store.append(Event::MissionCreated { title });
    let mission = MissionId::at(born.expect("mission").seq);
    let first = after(&page, mission, "the first file", None);
    left(&page, first, None, ("a.txt", "a\n"), 0);
    after(&page, mission, "the second file", Some(first));
    let (status, why) = page.press(&json!({"order": "review", "task": first.born().get()}));
    assert_eq!(status, 409);
    assert!(why.contains("still to come"), "{why}");
    assert_eq!(grok.times(), 0);
}

/// An answer nobody can read, or none at all, is no review and no harm.
#[test]
fn a_review_that_fails_says_why() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let (grok, page) = Grok::beside(&base);
    pick(&page, "grok");
    let (task, _) = worked_on(&page, 0);
    let review = json!({"order": "review", "task": task.born().get()});
    let key = format!("AKIA{}", "A1B2C3D4E5F6G7H8");
    for (said, expected) in [
        (
            json!({"text": "All good!", "is_error": false}).to_string(),
            "not in the form",
        ),
        (
            json!({"text": format!("{key} is no key."), "is_error": true}).to_string(),
            "is no key",
        ),
        (
            json!({"text": "You have used it up.", "is_error": true}).to_string(),
            "used it up",
        ),
        ("a page of help".to_owned(), "grok login"),
    ] {
        grok.says_just(&said);
        page.do_press(&review);
        quiet(&page);
        let why = page.events().into_iter().rev().find_map(|(_, e)| match e {
            Event::ReviewFailed { why, .. } => Some(why),
            _ => None,
        });
        let why = why.expect("a reason");
        assert!(why.contains(expected), "{expected} in {why}");
    }
    let mut found = finding(false);
    found["shows"] = json!(format!("Anybody can read {key}."));
    grok.says(&json!({"verdict": format!("{key} is in it."), "findings": [found]}));
    page.do_press(&review);
    quiet(&page);
    assert_eq!(kinds(&page, "review_made"), 1);
    assert!(!format!("{:?}", page.events()).contains(&key));
    assert!(matches!(page.state(task), TaskState::Accomplished { .. }));
}

/// Nobody has to wait for a review, and the page stays where it is until it is
/// over.
#[test]
fn a_review_can_be_skipped() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let (grok, page) = Grok::beside(&base);
    grok.says(&json!({"verdict": "Good.", "findings": []}));
    grok.is_slow();
    pick(&page, "grok");
    let (task, _) = worked_on(&page, 0);
    page.do_press(&json!({"order": "review", "task": task.born().get()}));
    let reading = wait("the review to begin", || {
        let status = page.told("status")?;
        (grok.times() == 1).then(|| status["reviewing"][0].clone())
    });
    assert_eq!(reading["by"], "Grok");
    assert_eq!(reading["task"], json!(task.born().get()));
    let skip = json!({"order": "skip", "mission": reading["mission"]});
    page.do_press(&skip);
    let Event::ReviewFailed { why, .. } = read(&page) else {
        panic!("it was made");
    };
    assert!(why.contains("You skipped it"), "{why}");
    quiet(&page);
    assert_eq!(page.press(&skip).0, 409);
}

/// A Claude that answers once. What it was asked comes out at the other end.
fn claude(answer: &'static [(&'static str, &'static str)]) -> (String, Receiver<Value>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("address"));
    let (tell, asked) = mpsc::channel();
    thread::spawn(move || {
        for mut socket in listener.incoming().flatten() {
            let mut reader = BufReader::new(socket.try_clone().expect("socket"));
            let mut length = 0;
            let mut line = String::new();
            while reader.read_line(&mut line).is_ok_and(|n| n > 2) {
                if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                    length = n.trim().parse().unwrap_or(0);
                }
                line.clear();
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).expect("body");
            let _ = tell.send(serde_json::from_slice(&body).expect("json"));
            let mut all = String::from(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
            );
            for (name, data) in answer {
                let _ = write!(all, "event: {name}\ndata: {data}\n\n");
            }
            let _ = socket.write_all(all.as_bytes());
            // Closed while something is still unread, Windows takes back the
            // answer as well. So: say that this is all, and hear the client out.
            let _ = socket.shutdown(Shutdown::Write);
            let _ = socket.set_read_timeout(Some(Duration::from_secs(2)));
            let _ = reader.read_to_end(&mut Vec::new());
        }
    });
    (base, asked)
}

/// Anthropic's own client, a server that only pretends, and what it costs.
#[test]
fn claude_reads_it_for_money() {
    let (_brain, base) = Brain::start(&[MODEL], Mood::Idles);
    let (at, asked) = claude(&[
        (
            "message_start",
            r#"{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-opus-5-6","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1000,"output_tokens":1}}}"#,
        ),
        (
            "content_block_start",
            r#"{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#,
        ),
        (
            "content_block_delta",
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"{\"verdict\": \"Good.\", \"findings\": []}"}}"#,
        ),
        (
            "content_block_stop",
            r#"{"type":"content_block_stop","index":0}"#,
        ),
        (
            "message_delta",
            r#"{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":200}}"#,
        ),
        ("message_stop", r#"{"type":"message_stop"}"#),
    ]);
    let page = Page::among(&base, Some(MODEL), |dir| {
        vec![
            ("ANTHROPIC_API_KEY", "not-a-key".into()),
            ("ANTHROPIC_BASE_URL", at.into()),
            ("USERPROFILE", dir.as_os_str().to_owned()),
            ("HOME", dir.as_os_str().to_owned()),
        ]
    });
    let known = page.ask("reviewer");
    assert_eq!(known["claude"]["signed_in"], json!(true));
    assert_eq!(known["claude"]["models"][0]["id"], "claude-opus-5-6");
    let other = json!({"who": "claude", "model": "gpt-9"});
    let (status, _) = page.press(&json!({"order": "reviewer", "setting": other}));
    assert_eq!(status, 409);

    pick(&page, "claude");
    let (task, _) = worked_on(&page, 0);
    page.do_press(&json!({"order": "review", "task": task.born().get()}));
    let made = read(&page);
    let Event::ReviewMade {
        by, verdict, spent, ..
    } = &made
    else {
        panic!("{made:?}");
    };
    assert_eq!(
        (by.as_str(), verdict.as_str()),
        ("Claude Opus 5.6", "Good.")
    );
    // 1000 read at 4 dollars a million, 200 written at 20.
    assert_eq!(spent.micro_dollars, Some(8000));
    let asked = asked
        .recv_timeout(Duration::from_secs(5))
        .expect("a request");
    assert_eq!(asked["model"], "claude-opus-5-6");
    assert_eq!(asked["output_config"]["effort"], "medium");
    assert_eq!(asked["fallbacks"], "default");
    assert!(asked["tools"].is_null(), "it gets no tools");
    assert!(asked["messages"].to_string().contains("+two"));
}
