use std::time::Instant;

use reqwest::{Client, StatusCode, header::HeaderMap};

use crate::types::{CheckDetails, ServiceCategory, ServiceCheckGoal, ServiceOutcome, TargetMeta, UnlockItem};
use crate::utils::{classify_common_status, details_with_http, elapsed_ms, fetch_bounded, is_geo_blocked_text};

pub(crate) const NPM_ID: &str = "builtin:npm";
pub(crate) const NPM_NAME: &str = "npm Registry";
const NPM_PING_URL: &str = "https://registry.npmjs.org/-/ping";

pub(crate) const NPM_META: TargetMeta<'static> = TargetMeta {
    id: NPM_ID,
    name: NPM_NAME,
    category: ServiceCategory::Dev,
    goal: ServiceCheckGoal::FeatureAvailability,
    scope: "npm Registry health endpoint (/-/ping)",
};

pub(super) async fn check_npm(client: &Client) -> UnlockItem {
    let started = Instant::now();
    let fetched = match fetch_bounded(client, NPM_PING_URL).await {
        Ok(fetched) => fetched,
        Err((outcome, detail)) => {
            return UnlockItem::finish(NPM_META, outcome, details_with_http(started, None, None, detail, None));
        }
    };

    let (outcome, detail, retry_after) = classify_response(fetched.status, &fetched.headers, &fetched.body);
    UnlockItem::finish(
        NPM_META,
        outcome,
        CheckDetails {
            latency_ms: Some(elapsed_ms(started)),
            evidence_detail: Some(detail.to_string()),
            retry_after_secs: retry_after,
            http_status: Some(fetched.status.as_u16()),
            ..Default::default()
        },
    )
}

pub(crate) fn classify_response(
    status: StatusCode,
    headers: &HeaderMap,
    body: &str,
) -> (ServiceOutcome, &'static str, Option<u32>) {
    let lower = body.to_ascii_lowercase();
    if let Some(common) = classify_common_status(status, headers, &lower) {
        return common;
    }
    if is_geo_blocked_text(&lower) {
        return (
            ServiceOutcome::Restricted,
            "Explicit regional restriction detected",
            None,
        );
    }
    if status.is_success() && serde_json::from_str::<serde_json::Value>(body).is_ok_and(|val| val.is_object()) {
        return (
            ServiceOutcome::Available,
            "npm Registry /-/ping returned valid JSON object",
            None,
        );
    }
    (
        ServiceOutcome::ErrorNetwork,
        "Unexpected response from npm Registry",
        None,
    )
}
