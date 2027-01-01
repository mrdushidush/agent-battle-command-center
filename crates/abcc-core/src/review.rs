//! What somebody outside the crew found in finished work.
//!
//! Grok or Claude reads the work of an order once, if the operator wants that.
//! They advise. The checks decide whether work is good and the operator decides
//! whether it is taken; a serious finding only sends the work back to the crew,
//! and only once.

use serde::{Deserialize, Serialize};

/// One thing that is wrong, as the reviewer says it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Finding {
    /// The file, and the line if there is one.
    #[serde(default)]
    pub place: String,
    pub problem: String,
    /// What somebody does, and what goes wrong then.
    #[serde(default)]
    pub shows: String,
    /// The order is not met, or whoever uses this runs into it.
    #[serde(default)]
    pub serious: bool,
}

/// What a review took, as far as the reviewer says.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Spent {
    pub ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens_in: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens_out: Option<u64>,
    /// In millionths of a dollar. Not there when nobody is billed for it, or
    /// when the price is not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub micro_dollars: Option<u64>,
}
