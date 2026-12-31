//! What the model is saying right now, for the page.
//!
//! The log gets a call when it is finished. The words before that, and the
//! thinking, are shown while they come and are kept nowhere.

use std::sync::Arc;

use abcc_core::redact::Secrets;
use abcc_engine::provider::{
    ApiRequest, Delta, Provider, ProviderClass, ProviderError, ProviderId, TurnStream,
};
use abcc_web::{Live, Piece};

/// As much of a call's arguments as the page can use: a command, or a file's
/// first lines. The whole of it is in the tree a moment later.
const ARGUMENTS: usize = 8_000;

/// A provider whose words are also heard by the page.
pub(crate) struct Tap<P> {
    pub inner: P,
    pub live: Arc<Live>,
    pub secrets: Secrets,
}

impl<P: Provider> Provider for Tap<P> {
    fn id(&self) -> ProviderId {
        self.inner.id()
    }

    fn class(&self) -> ProviderClass {
        self.inner.class()
    }

    fn start(&self, req: &ApiRequest<'_>) -> Result<Box<dyn TurnStream>, ProviderError> {
        self.live.turn();
        Ok(Box::new(Listening {
            inner: self.inner.start(req)?,
            live: Arc::clone(&self.live),
            secrets: self.secrets.clone(),
            line: Line::default(),
        }))
    }
}

struct Listening {
    inner: Box<dyn TurnStream>,
    live: Arc<Live>,
    secrets: Secrets,
    line: Line,
}

/// The line that is being written. A secret can arrive in halves, so a word is
/// passed on only when it is finished, and it is looked at together with the
/// words before it: `password:` is what gives the next one away.
#[derive(Default)]
struct Line {
    thinking: bool,
    raw: String,
    /// What has been passed on of it, with the secrets taken out.
    said: String,
}

impl TurnStream for Listening {
    fn next_delta(&mut self) -> Option<Result<Delta, ProviderError>> {
        let next = self.inner.next_delta();
        match &next {
            Some(Ok(Delta::Text(text))) => self.hear(false, text),
            Some(Ok(Delta::Reasoning(text))) => self.hear(true, text),
            Some(Ok(Delta::ToolCallOpened { tool })) => {
                self.finish_line();
                self.live.say(Piece::Writing { tool: tool.clone() });
            }
            Some(Ok(Delta::ToolCall(call))) => {
                self.finish_line();
                // Scrubbed whole and cut after, so that the cut can't split a
                // secret and leave a half that no longer looks like one.
                let arguments = self.secrets.scrub(call.arguments.as_str()).text;
                self.live.say(Piece::Call {
                    tool: call.tool.clone(),
                    arguments: arguments.as_str().chars().take(ARGUMENTS).collect(),
                });
            }
            Some(Ok(Delta::Closed { .. }) | Err(_)) | None => self.finish_line(),
            Some(Ok(_)) => {}
        }
        next
    }
}

impl Listening {
    fn hear(&mut self, thinking: bool, text: &str) {
        if thinking != self.line.thinking {
            self.finish_line();
            self.line.thinking = thinking;
        }
        for part in text.split_inclusive('\n') {
            self.line.raw.push_str(part);
            if part.ends_with('\n') {
                self.finish_line();
            } else if part.contains(char::is_whitespace) {
                let words = self.line.raw.rfind(char::is_whitespace).unwrap_or(0);
                self.pass_on(words);
            }
        }
    }

    fn finish_line(&mut self) {
        self.pass_on(self.line.raw.len());
        self.line.raw.clear();
        self.line.said.clear();
    }

    /// Pass on what is new in the first `upto` bytes of the line.
    fn pass_on(&mut self, upto: usize) {
        let clean = self.secrets.scrub(&self.line.raw[..upto]).text;
        // Taking a secret out can only change the end of what was passed on, and
        // then there is nothing to add until the line has moved past it.
        let Some(new) = clean.as_str().strip_prefix(self.line.said.as_str()) else {
            return;
        };
        if new.is_empty() {
            return;
        }
        let text = new.to_owned();
        self.live.say(if self.line.thinking {
            Piece::Thinking { text }
        } else {
            Piece::Text { text }
        });
        self.line.said = clean.into_string();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Words(Vec<Delta>);

    impl TurnStream for Words {
        fn next_delta(&mut self) -> Option<Result<Delta, ProviderError>> {
            (!self.0.is_empty()).then(|| Ok(self.0.remove(0)))
        }
    }

    fn heard(deltas: Vec<Delta>) -> Vec<Piece> {
        let live = Arc::new(Live::default());
        let mut stream = Listening {
            inner: Box::new(Words(deltas)),
            live: Arc::clone(&live),
            secrets: Secrets::shapes_only().with_literal("tr0ub4dor-and-3"),
            line: Line::default(),
        };
        while stream.next_delta().is_some() {}
        live.said()
    }

    fn text(s: &str) -> Delta {
        Delta::Text(s.to_owned())
    }

    #[test]
    fn words_come_through_in_order_and_whole() {
        assert_eq!(
            heard(vec![
                Delta::Reasoning("Let me l".to_owned()),
                Delta::Reasoning("ook.\n\nNow".to_owned()),
                text("I will "),
                text("add a test."),
                Delta::ToolCallOpened {
                    tool: "bash".to_owned()
                },
            ]),
            [
                Piece::Thinking {
                    text: "Let me look.\n\nNow".to_owned()
                },
                Piece::Text {
                    text: "I will add a test.".to_owned()
                },
                Piece::Writing {
                    tool: "bash".to_owned()
                },
            ]
        );
    }

    #[test]
    fn a_secret_that_arrives_in_halves_is_not_shown() {
        let said = heard(vec![
            text("it is tr0ub"),
            text("4dor-and"),
            text("-3 and that was it"),
        ]);
        let [Piece::Text { text }] = said.as_slice() else {
            panic!("one text: {said:?}");
        };
        assert!(!text.contains("tr0ub"), "{text}");
        assert!(text.ends_with(" and that was it"), "{text}");
    }
}
