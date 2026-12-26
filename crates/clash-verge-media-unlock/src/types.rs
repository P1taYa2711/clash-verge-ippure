use serde::{Deserialize, Serialize};

use super::utils::{country_code_to_emoji, get_local_date_string, get_unix_millis};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ServiceCategory {
    Ai,
    Dev,
    Media,
    Social,
    Custom,
    #[default]
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ServiceCheckGoal {
    #[default]
    FeatureAvailability,
    WebReachability,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ServiceOutcome {
    #[default]
    Pending,
    Available,
    Restricted,
    WebReachable,
    RegionOnly,
    Challenge,
    LoginRequired,
    Forbidden,
    RateLimited,
    ErrorTls,
    ErrorDns,
    ErrorTimeout,
    ErrorNetwork,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ServiceExitFamily {
    Ipv4,
    Ipv6,
    #[default]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ServiceExitProof {
    TargetEchoedIp,
    #[default]
    Unconfirmed,
}

impl ServiceOutcome {
    /// Legacy display status string retained for compatibility with older UI consumers.
    pub const fn legacy_status(self) -> &'static str {
        match self {
            Self::Pending => "Pending",
            Self::Available => "Yes",
            Self::Restricted => "No",
            Self::WebReachable => "Web Reachable",
            Self::RegionOnly => "Region Only",
            Self::Challenge => "Risky",
            Self::LoginRequired => "Login Required",
            Self::Forbidden => "Forbidden",
            Self::RateLimited => "Rate Limited",
            Self::ErrorTls => "Failed (TLS Certificate)",
            Self::ErrorDns => "Failed (DNS)",
            Self::ErrorTimeout => "Failed (Timeout)",
            Self::ErrorNetwork => "Failed (Network Connection)",
            Self::Cancelled => "Cancelled",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ServiceTargetRequest {
    Builtin { id: String },
    Custom { id: String, name: String, url: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct ServiceBatchEvent {
    pub batch_id: String,
    pub item: UnlockItem,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct UnlockItem {
    pub id: String,
    pub name: String,
    pub category: ServiceCategory,
    pub goal: ServiceCheckGoal,
    pub outcome: ServiceOutcome,
    pub status: String,
    pub region: Option<String>,
    pub check_time: Option<String>,
    pub checked_at_ms: Option<i64>,
    pub latency_ms: Option<u32>,
    pub verification_scope: Option<String>,
    pub evidence_detail: Option<String>,
    pub retry_after_secs: Option<u32>,
    pub http_status: Option<u16>,
    pub exit_proof: ServiceExitProof,
    pub exit_family: ServiceExitFamily,
    pub observed_exit_ip: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct TargetMeta<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub category: ServiceCategory,
    pub goal: ServiceCheckGoal,
    pub scope: &'a str,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct CheckDetails {
    pub region: Option<String>,
    pub latency_ms: Option<u32>,
    pub evidence_detail: Option<String>,
    pub retry_after_secs: Option<u32>,
    pub http_status: Option<u16>,
    pub status_override: Option<&'static str>,
    pub exit_proof: ServiceExitProof,
    pub exit_family: ServiceExitFamily,
    pub observed_exit_ip: Option<String>,
}

impl UnlockItem {
    pub fn pending_target(id: &str, name: &str, category: ServiceCategory, goal: ServiceCheckGoal) -> Self {
        Self {
            id: id.to_string(),
            name: name.to_string(),
            category,
            goal,
            outcome: ServiceOutcome::Pending,
            status: ServiceOutcome::Pending.legacy_status().to_string(),
            region: None,
            check_time: None,
            checked_at_ms: None,
            latency_ms: None,
            verification_scope: None,
            evidence_detail: None,
            retry_after_secs: None,
            http_status: None,
            exit_proof: ServiceExitProof::Unconfirmed,
            exit_family: ServiceExitFamily::Unknown,
            observed_exit_ip: None,
        }
    }

    pub(crate) fn finish(meta: TargetMeta<'_>, outcome: ServiceOutcome, details: CheckDetails) -> Self {
        let status = details.status_override.unwrap_or_else(|| outcome.legacy_status());
        Self {
            id: meta.id.to_string(),
            name: meta.name.to_string(),
            category: meta.category,
            goal: meta.goal,
            outcome,
            status: status.to_string(),
            region: details.region,
            check_time: Some(get_local_date_string()),
            checked_at_ms: Some(get_unix_millis()),
            latency_ms: details.latency_ms,
            verification_scope: Some(meta.scope.to_string()),
            evidence_detail: details.evidence_detail,
            retry_after_secs: details.retry_after_secs,
            http_status: details.http_status,
            exit_proof: details.exit_proof,
            exit_family: details.exit_family,
            observed_exit_ip: details.observed_exit_ip,
        }
    }

    pub(crate) fn region_label(country_code: &str) -> String {
        let emoji = country_code_to_emoji(country_code);
        format!("{emoji}{country_code}")
    }
}
