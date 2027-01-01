//! LM Studio's own door: which models it has, and loading and unloading them.
//!
//! The chat dialect cannot do either. This is `/api/v1/models`, which came with
//! LM Studio 0.4; a server without it is one ABCC cannot manage, and says so.

use std::time::Duration;

use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::confirm::{self, ConfirmError};
use crate::{cli, ops};

/// A large model from a slow disk.
const LOADING: Duration = Duration::from_mins(10);

/// Where the model server is, and the key to it.
#[derive(Debug, Clone)]
pub(crate) struct Server {
    pub base: String,
    pub key: Option<String>,
}

impl Server {
    /// The one that a run with these arguments asks.
    pub(crate) fn of(args: &cli::Run) -> Server {
        Server {
            base: ops::base_url(args.base_url.as_deref()),
            key: ops::api_key(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Model {
    #[serde(rename = "type")]
    pub kind: String,
    /// What a request names it by.
    pub key: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub quantization: Option<Quantization>,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub max_context_length: u32,
    #[serde(default)]
    pub loaded_instances: Vec<Instance>,
    #[serde(default)]
    pub capabilities: Capabilities,
}

/// How small its numbers were made.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Quantization {
    #[serde(default)]
    pub name: Option<String>,
}

/// A model in memory. The same one can be there twice, under two ids.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Instance {
    pub id: String,
    #[serde(default)]
    pub config: Value,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub(crate) struct Capabilities {
    pub trained_for_tool_use: bool,
    pub reasoning: Option<Reasoning>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Reasoning {
    /// `off` and `on`, or levels such as `low`.
    pub allowed_options: Vec<String>,
    pub default: String,
}

impl Model {
    /// The model's name for people.
    pub(crate) fn name(&self) -> &str {
        if self.display_name.is_empty() {
            &self.key
        } else {
            &self.display_name
        }
    }

    /// Whether it writes. The small ones that only search do not count as a
    /// loaded model, and are nobody's worker.
    pub(crate) fn writes(&self) -> bool {
        self.kind != "embedding"
    }
}

impl Server {
    /// Every model that can write. `None` for a server that has no such list.
    pub(crate) fn models(&self) -> Result<Option<Vec<Model>>, ConfirmError> {
        #[derive(Deserialize)]
        struct Listed {
            models: Vec<Model>,
        }
        match confirm::ask(
            &self.url("models"),
            self.key.as_deref(),
            None,
            confirm::LISTING,
        ) {
            Ok(body) => Ok(serde_json::from_str(&body)
                .ok()
                .map(|listed: Listed| listed.models.into_iter().filter(Model::writes).collect())),
            Err(ConfirmError::Status { .. }) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Loads a model next to whatever is there: the caller makes room first.
    pub(crate) fn load(&self, model: &str, settings: Map<String, Value>) -> Result<(), String> {
        let mut body = settings;
        body.insert("model".to_owned(), json!(model));
        self.order("models/load", &Value::Object(body), LOADING)
    }

    pub(crate) fn unload(&self, instance: &str) -> Result<(), String> {
        let body = json!({ "instance_id": instance });
        self.order("models/unload", &body, Duration::from_mins(1))
    }

    fn order(&self, path: &str, body: &Value, within: Duration) -> Result<(), String> {
        match confirm::ask(&self.url(path), self.key.as_deref(), Some(body), within) {
            Ok(_) => Ok(()),
            Err(ConfirmError::Status { body, .. }) => Err(reason(&body)),
            Err(e) => Err(e.to_string()),
        }
    }

    fn url(&self, path: &str) -> String {
        format!("{}/api/v1/{path}", confirm::root(&self.base))
    }
}

/// The sentence in LM Studio's error, or all of it.
fn reason(body: &str) -> String {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|b| b.pointer("/error/message")?.as_str().map(str::to_owned))
        .unwrap_or_else(|| body.to_owned())
}
