use std::time::Instant;

use reqwest::{Client, StatusCode, header::HeaderMap};

use crate::types::{CheckDetails, ServiceCategory, ServiceCheckGoal, ServiceOutcome, TargetMeta, UnlockItem};
use crate::utils::{
    classify_common_status, details_with_http, elapsed_ms, fetch_bounded, is_geo_blocked_text, parse_retry_after_secs,
};

pub(crate) const GITHUB_ID: &str = "builtin:github";
pub(crate) const GITHUB_NAME: &str = "GitHub";
const GITHUB_ZEN_URL: &str = "https://api.github.com/zen";

pub(crate) const GITHUB_META: TargetMeta<'static> = TargetMeta {
    id: GITHUB_ID,
    name: GITHUB_NAME,
    category: ServiceCategory::Dev,
    goal: ServiceCheckGoal::FeatureAvailability,
    scope: "GitHub public API (/zen)",
};

pub(super) async fn check_github(client: &Client) -> UnlockItem {
    let started = Instant::now();
    let fetched = match fetch_bounded(client, GITHUB_ZEN_URL).await {
        Ok(fetched) => fetched,
        Err((outcome, detail)) => {
            return UnlockItem::finish(
                GITHUB_META,
                outcome,
                details_with_http(started, None, None, detail, None),
            );
        }
    };

    let (outcome, detail, retry_after) = classify_response(fetched.status, &fetched.headers, &fetched.body);
    UnlockItem::finish(
        GITHUB_META,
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
    if status == StatusCode::FORBIDDEN
        && headers
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.trim() == "0")
    {
        return (
            ServiceOutcome::RateLimited,
            "GitHub API rate limit exhausted (x-ratelimit-remaining=0)",
            parse_retry_after_secs(headers),
        );
    }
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
    let has_github_header = headers.contains_key("x-github-request-id");
    let trimmed = body.trim();
    let looks_like_html = lower.contains("<html") || lower.contains("<!doctype");
    if !status.is_success() || trimmed.is_empty() {
        return (
            ServiceOutcome::ErrorNetwork,
            "Unexpected response from GitHub API",
            None,
        );
    }
    if has_github_header || !looks_like_html {
        return (
            ServiceOutcome::Available,
            "GitHub public API responded with valid payload",
            None,
        );
    }
    (
        ServiceOutcome::ErrorNetwork,
        "Unexpected response from GitHub API",
        None,
    )
}
