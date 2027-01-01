//! Which model works, with which settings, and never two at once.
//!
//! 🚨 **One model in memory, one job at a time.** A second model next to a large
//! one fills the graphics card and then the computer's memory, and the whole
//! computer stops answering (it happened on 2027-01-01). So a model is only ever
//! loaded into an empty server, always for one job at a time, and what the server
//! holds afterwards is looked at again.
//!
//! What is not set is not sent, and then LM Studio's own settings for the model
//! count, including the ones its owner saved there.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::io::ErrorKind;
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Once, OnceLock};
use std::{fs, io, thread};

use abcc_engine::provider::{Hundredths, Sampling, Temperature, Thinking};
use abcc_engine::turn::Limits;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::lmstudio::{Model, Server};
use crate::{AppError, cli, home, ops};

/// What the operator set for one model. `None` leaves it to LM Studio, and for
/// the longest answer, the temperature and the longest thinking to ABCC.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    // these count when the model is loaded
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_length: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eval_batch_size: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flash_attention: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub num_experts: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offload_kv_cache_to_gpu: Option<bool>,
    // these travel with every question
    #[serde(skip_serializing_if = "Option::is_none")]
    pub longest_answer: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking: Option<Thinking>,
    /// In letters.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub longest_thinking: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_k: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_p: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeat_penalty: Option<f64>,
}

impl Settings {
    /// Says what is out of range, in the words of the page.
    fn check(&self, model: &Model) -> Result<(), String> {
        let largest = if model.max_context_length == 0 {
            u32::MAX
        } else {
            model.max_context_length
        };
        whole("The context length", self.context_length, 2048..=largest)?;
        whole("The longest answer", self.longest_answer, 256..=131_072)?;
        if let (Some(context), Some(answer)) = (self.context_length, self.longest_answer)
            && answer >= context
        {
            return Err("The longest answer has to be shorter than the context length.".to_owned());
        }
        whole(
            "The longest thinking",
            self.longest_thinking,
            1000..=1_000_000,
        )?;
        whole("The batch size", self.eval_batch_size, 32..=16_384)?;
        whole("The number of experts", self.num_experts, 1..=256)?;
        whole("Top K", self.top_k, 1..=1000)?;
        part("The temperature", self.temperature, 0.0..=2.0)?;
        part("Top P", self.top_p, 0.01..=1.0)?;
        part("Min P", self.min_p, 0.0..=1.0)?;
        part("The repeat penalty", self.repeat_penalty, 0.5..=2.0)
    }

    /// The fields of a load request. One job at a time is not a choice.
    fn for_loading(&self) -> Map<String, Value> {
        let mut body = Map::new();
        body.insert("parallel".to_owned(), json!(1));
        for (name, value) in [
            ("context_length", self.context_length.map(|v| json!(v))),
            ("eval_batch_size", self.eval_batch_size.map(|v| json!(v))),
            ("flash_attention", self.flash_attention.map(|v| json!(v))),
            ("num_experts", self.num_experts.map(|v| json!(v))),
            (
                "offload_kv_cache_to_gpu",
                self.offload_kv_cache_to_gpu.map(|v| json!(v)),
            ),
        ] {
            if let Some(value) = value {
                body.insert(name.to_owned(), value);
            }
        }
        body
    }

    /// Fills in what the command line left open.
    fn fill(&self, args: &mut cli::Run) {
        let number = |v: Option<f64>| v.and_then(Hundredths::new);
        args.temperature = args.temperature.or_else(|| {
            number(self.temperature).map(|t| {
                if t.value() == 0.0 {
                    Temperature::Zero
                } else {
                    Temperature::Set(t)
                }
            })
        });
        args.reasoning_ceiling = args
            .reasoning_ceiling
            .or_else(|| self.longest_thinking.map(|n| n as usize));
        args.sampling = Sampling {
            longest_answer: self.longest_answer,
            thinking: self.thinking,
            top_p: number(self.top_p),
            top_k: self.top_k,
            min_p: number(self.min_p),
            repeat_penalty: number(self.repeat_penalty),
        };
    }

    /// Whether a model that was loaded with `config` was loaded with these. LM
    /// Studio rounds the context up: 24000 became 24064 (2027-01-01).
    fn fits(&self, config: &Value) -> bool {
        self.for_loading().iter().all(|(name, wanted)| {
            let Some(is) = config.get(name) else {
                return true;
            };
            match (name.as_str(), is.as_u64(), wanted.as_u64()) {
                ("context_length", Some(is), Some(wanted)) => (wanted..wanted + 1024).contains(&is),
                _ => is == wanted,
            }
        })
    }
}

fn whole(what: &str, value: Option<u32>, range: RangeInclusive<u32>) -> Result<(), String> {
    match value {
        Some(v) if !range.contains(&v) => Err(format!(
            "{what} has to be from {} to {}.",
            range.start(),
            range.end()
        )),
        _ => Ok(()),
    }
}

fn part(what: &str, value: Option<f64>, range: RangeInclusive<f64>) -> Result<(), String> {
    match value {
        Some(v) if !range.contains(&v) => Err(format!(
            "{what} has to be from {} to {}.",
            range.start(),
            range.end()
        )),
        _ => Ok(()),
    }
}

/// What a run's log says about the settings its answers were made with.
pub(crate) fn in_the_log(limits: &Limits) -> Option<String> {
    let set = limits.sampling;
    if set == Sampling::default() {
        return None;
    }
    let mut note = "settings:".to_owned();
    for (name, value) in [
        ("longest answer", set.longest_answer.map(|v| v.to_string())),
        (
            "thinking",
            set.thinking.map(|v| format!("{v:?}").to_lowercase()),
        ),
        ("top p", set.top_p.map(|v| v.to_string())),
        ("top k", set.top_k.map(|v| v.to_string())),
        ("min p", set.min_p.map(|v| v.to_string())),
        ("repeat penalty", set.repeat_penalty.map(|v| v.to_string())),
    ] {
        if let Some(value) = value {
            let _ = write!(note, " {name} {value},");
        }
    }
    let _ = write!(note, " temperature {}", limits.temperature);
    Some(note)
}

// ---------------------------------------------------------------------------
// the file
// ---------------------------------------------------------------------------

/// The settings of every model, and the model that worked last. One file for all
/// repositories, because it is about this computer.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Kept {
    pub last: Option<String>,
    settings: BTreeMap<String, Settings>,
    /// What ABCC loaded last, and with what. A setting that was taken back since
    /// then can't be seen in what the server reports: it reports a number, and
    /// not whose number it is.
    loaded: Option<Loaded>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Loaded {
    model: String,
    with: Settings,
}

fn file() -> PathBuf {
    home::shared_root().join("models.json")
}

/// Changes the file, and nobody else does in the meantime: two pages, two
/// repositories, or a load that ends while somebody presses Save.
fn change(how: impl FnOnce(&mut Kept)) -> Result<(), AppError> {
    let path = file();
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let turn = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path.with_extension("lock"))?;
    turn.lock()?;
    let mut kept = Kept::from(&path)?;
    how(&mut kept);
    Ok(kept.write(&path)?)
}

impl Kept {
    pub(crate) fn read() -> Result<Kept, AppError> {
        Kept::from(&file())
    }

    fn from(path: &Path) -> Result<Kept, AppError> {
        match fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).map_err(|e| {
                AppError::Refused(format!(
                    "The model settings in {} cannot be read: {e}. Correct the file, or delete it \
                     to start with LM Studio's own settings.",
                    path.display()
                ))
            }),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Kept::default()),
            Err(e) => Err(e.into()),
        }
    }

    /// Whole or not at all: a power cut must not cost the settings.
    fn write(&self, path: &Path) -> io::Result<()> {
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder)?;
        }
        let new = path.with_extension(format!("{}.new", std::process::id()));
        fs::write(&new, serde_json::to_string_pretty(self)?)?;
        fs::rename(new, path)
    }

    pub(crate) fn of(&self, model: &str) -> Settings {
        self.settings.get(model).copied().unwrap_or_default()
    }

    /// Whether this model, which the server says it loaded with `config`, is
    /// loaded the way it is set now.
    fn as_set(&self, model: &str, config: &Value) -> bool {
        let now = self.of(model);
        let taken_back = self.loaded.as_ref().is_some_and(|l| {
            l.model == model && l.with.fits(config) && l.with.for_loading() != now.for_loading()
        });
        now.fits(config) && !taken_back
    }
}

/// Keeps new settings for a model. Nothing set is the way back to LM Studio's.
pub(crate) fn set(server: &Server, model: &str, settings: Settings) -> Result<(), AppError> {
    let models = managed(server)?;
    settings
        .check(find(&models, model)?)
        .map_err(AppError::Refused)?;
    change(|kept| {
        if settings == Settings::default() {
            kept.settings.remove(model);
        } else {
            kept.settings.insert(model.to_owned(), settings);
        }
    })
}

// ---------------------------------------------------------------------------
// the server
// ---------------------------------------------------------------------------

/// The names for people. Two files of one model have the same one, and then it
/// takes what makes them different: how small their numbers were made.
fn told_apart(models: &[Model]) -> Vec<String> {
    let twice = |m: &Model| models.iter().filter(|o| o.name() == m.name()).count() > 1;
    let named = |m: &Model| m.quantization.as_ref().and_then(|q| q.name.clone());
    // Also that can be the same. The key never is.
    let kind = |m: &Model| {
        let same = |o: &&Model| o.name() == m.name() && named(o) == named(m);
        named(m).filter(|_| models.iter().filter(same).count() == 1)
    };
    models
        .iter()
        .map(|m| match (twice(m), kind(m)) {
            (false, _) => m.name().to_owned(),
            (true, Some(kind)) => format!("{} {kind}", m.name()),
            (true, None) => format!("{} ({})", m.name(), m.key),
        })
        .collect()
}

/// How much memory the graphics card has, in bytes. `None` until the driver has
/// said it, and for good where nobody can be asked.
fn card() -> Option<u64> {
    static ASKED: Once = Once::new();
    static SAID: OnceLock<u64> = OnceLock::new();
    // Beside the page's question: a driver that hangs must not keep the list away.
    ASKED.call_once(|| {
        thread::spawn(|| {
            let out = Command::new("nvidia-smi")
                .args(["--query-gpu=memory.total", "--format=csv,noheader,nounits"])
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output();
            if let Some(bytes) = out.ok().and_then(|o| memory_of(&o.stdout)) {
                let _ = SAID.set(bytes);
            }
        });
    });
    SAID.get().copied()
}

/// One line for each card, in MiB. LM Studio spreads a model over all of them.
fn memory_of(said: &[u8]) -> Option<u64> {
    let lines = String::from_utf8_lossy(said);
    let each = lines.lines().map(|l| l.trim().parse::<u64>().ok());
    let all = each.collect::<Option<Vec<u64>>>()?.into_iter().sum::<u64>();
    (all > 0).then_some(all * 1024 * 1024)
}

/// Everything the page shows about models.
pub(crate) fn overview(server: &Server) -> Result<Value, AppError> {
    let Some(models) = server.models()? else {
        return Ok(json!({ "managed": false }));
    };
    let kept = Kept::read()?;
    let limits = Limits::default();
    let names = told_apart(&models);
    let models: Vec<Value> = models
        .iter()
        .zip(names)
        .map(|(m, name)| {
            let settings = kept.of(&m.key);
            let thinking = m.capabilities.reasoning.as_ref();
            json!({
                "key": m.key,
                "name": name,
                "size": m.size_bytes,
                "largest_context": m.max_context_length,
                "tools": m.capabilities.trained_for_tool_use,
                "thinking": thinking.map(|t| &t.allowed_options),
                "thinks": thinking.map(|t| &t.default),
                "loaded": m.loaded_instances.first().map(|i| &i.config),
                "as_set": m.loaded_instances.first().is_none_or(|i| kept.as_set(&m.key, &i.config)),
                "settings": settings,
            })
        })
        .collect();
    Ok(json!({
        "managed": true,
        "card": card(),
        "last": kept.last,
        "models": models,
        "ours": {
            "longest_answer": abcc_engine::Head::Builders.budget(),
            "longest_thinking": limits.reasoning_ceiling,
        },
    }))
}

fn managed(server: &Server) -> Result<Vec<Model>, AppError> {
    server.models()?.ok_or_else(|| {
        AppError::Refused(
            "This model server does not let ABCC choose models. Load one there yourself."
                .to_owned(),
        )
    })
}

fn find<'a>(models: &'a [Model], key: &str) -> Result<&'a Model, AppError> {
    models
        .iter()
        .find(|m| m.key == key)
        .ok_or_else(|| AppError::Refused(format!("LM Studio has no model with the name {key}.")))
}

fn in_memory(models: &[Model]) -> Vec<(&Model, &str)> {
    models
        .iter()
        .flat_map(|m| m.loaded_instances.iter().map(move |i| (m, i.id.as_str())))
        .collect()
}

/// Empties the server's memory, and makes sure that it is empty.
pub(crate) fn unload(server: &Server) -> Result<(), AppError> {
    let models = managed(server)?;
    for (model, instance) in in_memory(&models) {
        server.unload(instance).map_err(|why| {
            AppError::Refused(format!("LM Studio did not unload {}: {why}", model.name()))
        })?;
    }
    let left = managed(server)?;
    match in_memory(&left).first() {
        None => Ok(()),
        Some((model, _)) => Err(AppError::Refused(format!(
            "LM Studio still holds {}. Unload it there.",
            model.name()
        ))),
    }
}

/// Loads this model as the only one, with the settings that are kept for it.
pub(crate) fn load(server: &Server, model: &str) -> Result<(), AppError> {
    let models = managed(server)?;
    let wanted = find(&models, model)?;
    let settings = Kept::read()?.of(model);
    settings.check(wanted).map_err(AppError::Refused)?;
    unload(server)?;
    server.load(model, settings.for_loading()).map_err(|why| {
        AppError::Refused(format!("LM Studio could not load {}: {why}", wanted.name()))
    })?;
    // Another program may have asked for another model at the same moment, and
    // LM Studio then loads that one too, or takes this one out again.
    let now = managed(server)?;
    match in_memory(&now).as_slice() {
        [(only, _)] if only.key == model => change(|kept| {
            kept.last = Some(model.to_owned());
            kept.loaded = Some(Loaded {
                model: model.to_owned(),
                with: settings,
            });
        }),
        [] => Err(AppError::Refused(format!(
            "LM Studio loaded {} and does not hold it any more. Try again.",
            wanted.name()
        ))),
        [(other, _)] => Err(AppError::Refused(format!(
            "Another program loaded {} at the same time. Press Load again if you want {}.",
            other.name(),
            wanted.name()
        ))),
        several => {
            let names: Vec<&str> = several.iter().map(|(m, _)| m.name()).collect();
            let all = names.join(" and ");
            unload(server)?;
            Err(AppError::Refused(format!(
                "Another program loaded a model at the same time, so there were two: {all}. \
                 Both are unloaded again."
            )))
        }
    }
}

/// The model a run works with, with its settings filled in. Loads the last one
/// if the server is empty, and loads the one it holds again if that was loaded
/// in another way than it is set now, or for more than one job at a time.
/// `loading` hears about it first.
pub(crate) fn for_a_run(
    server: &Server,
    args: &mut cli::Run,
    named: Option<String>,
    loading: impl FnOnce(&str),
) -> Result<bool, AppError> {
    let Some(models) = server.models()? else {
        return Ok(false);
    };
    let kept = Kept::read()?;
    let model = match (in_memory(&models).as_slice(), named) {
        ([], named) => {
            let wanted = named.or(kept.last).ok_or_else(|| {
                AppError::Refused("No model is loaded. Pick one under Model first.".to_owned())
            })?;
            loading(&wanted);
            load(server, &wanted)?;
            wanted
        }
        ([(only, instance)], Some(named)) if named != only.key && named != *instance => {
            return Err(AppError::Refused(format!(
                "LM Studio holds {}, and this run is for {named}. Load the one you want on the \
                 page of `abcc serve` or in LM Studio, or name the other one with --model.",
                only.key
            )));
        }
        ([(only, _)], _) => {
            let config = only.loaded_instances.first().map(|i| &i.config);
            if config.is_some_and(|c| !kept.as_set(&only.key, c)) {
                loading(&only.key);
                load(server, &only.key)?;
            } else {
                change(|kept| kept.last = Some(only.key.clone()))?;
            }
            only.key.clone()
        }
        (several, _) => {
            let all: Vec<&str> = several.iter().map(|(m, _)| m.name()).collect();
            return Err(AppError::Refused(format!(
                "LM Studio holds more than one model: {}. Press Load on the one you want under \
                 Model; the others are unloaded.",
                all.join(", ")
            )));
        }
    };
    // Read again: loading takes a while, and somebody may have pressed Save.
    Kept::read()?.of(&model).fill(args);
    args.model = Some(model);
    Ok(true)
}

/// The same for a run in a terminal, which always names its model.
pub(crate) fn for_a_terminal(
    args: &cli::Run,
    out: &mut impl std::io::Write,
) -> Result<cli::Run, AppError> {
    let mut args = args.clone();
    let named = ops::model_name(args.model.as_deref())?;
    let mut told = Ok(());
    for_a_run(&Server::of(&args), &mut args, Some(named), |model| {
        told =
            writeln!(out, "loading     {model}, for one job at a time").and_then(|()| out.flush());
    })?;
    told?;
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(max: u32) -> Model {
        serde_json::from_value(json!({"type": "llm", "key": "m", "max_context_length": max}))
            .expect("a model")
    }

    #[test]
    fn models_with_the_same_name_can_be_told_apart() {
        let one = |key: &str, name: &str, kind: &str| -> Model {
            serde_json::from_value(json!({
                "type": "llm", "key": key, "display_name": name,
                "quantization": {"name": kind, "bits_per_weight": 4},
            }))
            .expect("a model")
        };
        let names = told_apart(&[
            one("a@iq4_xs", "Big", "IQ4_XS"),
            one("a@q3_k_xl", "Big", "Q3_K_XL"),
            one("b", "Small", "Q8_0"),
            one("x/c", "Twin", "Q8_0"),
            one("y/c", "Twin", "Q8_0"),
        ]);
        assert_eq!(
            names,
            [
                "Big IQ4_XS",
                "Big Q3_K_XL",
                "Small",
                "Twin (x/c)",
                "Twin (y/c)"
            ]
        );
    }

    #[test]
    fn the_memory_of_the_card_is_what_the_driver_says_or_nothing() {
        assert_eq!(memory_of(b"16376\r\n"), Some(16376 * 1024 * 1024));
        assert_eq!(memory_of(b"8192\n8192\n"), Some(16384 * 1024 * 1024));
        assert_eq!(memory_of(b"[N/A]\n"), None);
        assert_eq!(memory_of(b""), None);
    }

    #[test]
    fn nothing_set_sends_nothing_but_one_job_at_a_time() {
        let body = Value::Object(Settings::default().for_loading());
        assert_eq!(body, json!({"parallel": 1}));
        let mut args = cli::Run::default();
        Settings::default().fill(&mut args);
        assert_eq!(args, cli::Run::default());
    }

    #[test]
    fn a_setting_out_of_range_says_what_the_range_is() {
        let settings = |text: &str| serde_json::from_str::<Settings>(text).expect("settings");
        let wrong = |text: &str| settings(text).check(&model(32_768)).expect_err(text);
        assert_eq!(
            wrong(r#"{"context_length": 40000}"#),
            "The context length has to be from 2048 to 32768."
        );
        assert_eq!(
            wrong(r#"{"temperature": 3}"#),
            "The temperature has to be from 0 to 2."
        );
        assert_eq!(
            wrong(r#"{"context_length": 8000, "longest_answer": 8000}"#),
            "The longest answer has to be shorter than the context length."
        );
        let good = r#"{"context_length": 32768, "temperature": 0.7, "thinking": "off"}"#;
        assert_eq!(settings(good).check(&model(32_768)), Ok(()));
    }

    #[test]
    fn a_context_that_was_rounded_up_is_the_one_that_was_asked_for() {
        let settings = Settings {
            context_length: Some(24_000),
            ..Settings::default()
        };
        assert!(settings.fits(&json!({"context_length": 24_064, "parallel": 1})));
        assert!(!settings.fits(&json!({"context_length": 32_000, "parallel": 1})));
        assert!(!settings.fits(&json!({"context_length": 23_999, "parallel": 1})));
        // More than one job at a time is never as set.
        assert!(!Settings::default().fits(&json!({"parallel": 4})));
        assert!(Settings::default().fits(&json!({"context_length": 9})));
    }

    /// The server says 20000 after the setting was taken back, and that is not
    /// what LM Studio would take by itself.
    #[test]
    fn a_setting_that_was_taken_back_is_not_in_force_until_the_next_load() {
        let with = Settings {
            context_length: Some(20_000),
            ..Settings::default()
        };
        let mut kept = Kept {
            loaded: Some(Loaded {
                model: "m".to_owned(),
                with,
            }),
            ..Kept::default()
        };
        let config = json!({"context_length": 20_000, "parallel": 1});
        assert!(!kept.as_set("m", &config));
        assert!(kept.as_set("another", &config));
        // Somebody loaded it again in LM Studio, with its own settings.
        assert!(kept.as_set("m", &json!({"context_length": 32_000, "parallel": 1})));
        kept.settings.insert("m".to_owned(), with);
        assert!(kept.as_set("m", &config));
        // What travels with the questions needs no new load.
        let warm = Settings {
            temperature: Some(0.5),
            ..with
        };
        kept.settings.insert("m".to_owned(), warm);
        assert!(kept.as_set("m", &config));
    }

    #[test]
    fn the_command_line_wins_over_the_page() {
        let settings = Settings {
            temperature: Some(0.7),
            longest_answer: Some(4000),
            ..Settings::default()
        };
        let mut args = cli::Run::default();
        settings.fill(&mut args);
        assert_eq!(
            args.temperature.map(|t| t.to_string()).as_deref(),
            Some("0.7")
        );
        assert_eq!(args.sampling.longest_answer, Some(4000));
        let mut args = cli::Run {
            temperature: Some(Temperature::Server),
            ..cli::Run::default()
        };
        settings.fill(&mut args);
        assert_eq!(args.temperature, Some(Temperature::Server));
    }

    #[test]
    fn the_file_comes_back_as_it_was_written() {
        let folder = tempfile::tempdir().expect("folder");
        let path = folder.path().join("deep").join("models.json");
        assert_eq!(Kept::from(&path).expect("no file").last, None);
        let mut kept = Kept {
            last: Some("m".to_owned()),
            ..Kept::default()
        };
        let settings = Settings {
            thinking: Some(Thinking::Off),
            ..Settings::default()
        };
        kept.settings.insert("m".to_owned(), settings);
        kept.write(&path).expect("write");
        kept.write(&path).expect("write over it");
        let back = Kept::from(&path).expect("read");
        assert_eq!((back.last.as_deref(), back.of("m")), (Some("m"), settings));
        fs::write(&path, "{").expect("break it");
        let why = Kept::from(&path).expect_err("broken").to_string();
        assert!(why.contains("cannot be read"), "{why}");
    }
}
