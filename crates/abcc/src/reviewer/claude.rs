//! Claude, through Anthropic's own client.
//!
//! It costs money for every review, which the page says before anybody picks it.
//! The client finds the sign-in by itself: a key in the environment, or what
//! `ant auth login` left on this computer. ABCC never holds either.

use std::time::Duration;

use abcc_core::review::Spent;
use abcc_engine::control::Watch;
use anthropic::credentials::profiles::ProfileConfig;
use anthropic::types::beta::messages::{
    BetaEffortLevel, BetaFallbacksParam, BetaJsonOutputFormat, BetaMessage, BetaMessageParam,
    BetaOutputConfig, BetaStopReason, MessageCreateParams,
};
use anthropic::{Client, ClientBuilder};
use serde::Serialize;

use super::{Answer, PATIENCE, schema};

/// A Claude that can be picked, with what a million tokens cost in dollars.
#[derive(Debug, Serialize)]
pub(super) struct Model {
    pub id: &'static str,
    pub name: &'static str,
    /// What it reads.
    input: f64,
    /// What it writes, and that includes what it thinks.
    output: f64,
}

/// The prices are Anthropic's own of 2026-12.
pub(super) const MODELS: &[Model] = &[
    Model {
        id: "claude-opus-5-6",
        name: "Claude Opus 5.6",
        input: 4.0,
        output: 20.0,
    },
    Model {
        id: "claude-sonnet-5-6",
        name: "Claude Sonnet 5.6",
        input: 2.0,
        output: 10.0,
    },
];

/// Room for the thinking and the answer.
const LONGEST: i64 = 32_000;

pub(super) fn named(id: &str) -> Option<&'static Model> {
    MODELS.iter().find(|m| m.id == id)
}

/// The one that was picked, or the best one.
pub(super) fn picked(id: Option<&str>) -> &'static Model {
    id.and_then(named).unwrap_or(&MODELS[0])
}

/// Whether the client would find a sign-in. Nothing is sent to find out.
pub(super) fn signed_in() -> bool {
    let set = |name| std::env::var(name).is_ok_and(|v| !v.trim().is_empty());
    set("ANTHROPIC_API_KEY") || set("ANTHROPIC_AUTH_TOKEN") || ProfileConfig::from_env().is_ok()
}

/// # Errors
///
/// Why there is no answer, as a sentence for the page.
pub(super) fn ask(model: Option<&str>, pages: &str, watch: &Watch) -> Result<Answer, String> {
    if !signed_in() {
        return Err("Nobody is signed in to Claude's API on this computer.".to_owned());
    }
    let client = ClientBuilder::from_env()
        .build()
        .map_err(|e| format!("Claude's sign-in can't be used: {e}."))?;
    ask_with(&client, picked(model), pages, watch)
}

fn ask_with(client: &Client, model: &Model, pages: &str, watch: &Watch) -> Result<Answer, String> {
    let params = MessageCreateParams::new(model.id, [BetaMessageParam::user(pages)], LONGEST)
        .output_config(
            BetaOutputConfig::new()
                .effort(BetaEffortLevel::Medium)
                .format(BetaJsonOutputFormat::new(schema())),
        )
        // Code about security can look like an attack to a filter. Another Claude
        // then answers in its place.
        .add_beta("server-side-fallback-2026-07-01")
        .fallbacks(BetaFallbacksParam::Default);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("The call to Claude could not be prepared: {e}."))?;
    let message = runtime.block_on(async {
        let asked = async {
            let stream = client.beta().messages().create_stream(params);
            let message = stream.accumulate().await?.final_message().await?;
            Ok::<_, anthropic::Error>(message)
        };
        tokio::select! {
            message = asked => message.map_err(|e| format!("Claude did not review it: {e}.")),
            () = skipped(watch) => Err("You skipped it.".to_owned()),
            () = tokio::time::sleep(PATIENCE) => Err("Claude gave no answer in ten minutes.".to_owned()),
        }
    })?;
    answer(&message)
}

/// Ends when the operator does not want to wait any more.
async fn skipped(watch: &Watch) {
    while !watch.interrupted() {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

fn answer(message: &BetaMessage) -> Result<Answer, String> {
    match &message.stop_reason {
        Some(BetaStopReason::EndTurn) => {}
        Some(BetaStopReason::Refusal) => return Err("Claude refused to read this.".to_owned()),
        Some(BetaStopReason::MaxTokens) => {
            return Err("Claude did not get to the end of its answer.".to_owned());
        }
        _ => return Err("Claude's answer can't be used. Ask once more.".to_owned()),
    }
    let count = |tokens: i64| u64::try_from(tokens).unwrap_or_default();
    let (read, wrote) = (
        count(message.usage.input_tokens),
        count(message.usage.output_tokens),
    );
    // Somebody else may have answered, whose price is another one.
    let price = named(message.model.as_str());
    Ok(Answer {
        text: message.text(),
        spent: Spent {
            tokens_in: Some(read),
            tokens_out: Some(wrote),
            micro_dollars: price.map(|m| dollars(m, read, wrote)),
            ..Spent::default()
        },
    })
}

/// In millionths, and a dollar for a million tokens is one millionth for one.
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
fn dollars(model: &Model, read: u64, wrote: u64) -> u64 {
    (model.input * read as f64 + model.output * wrote as f64).round() as u64
}
