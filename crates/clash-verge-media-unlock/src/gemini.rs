use std::time::Instant;

use reqwest::{Client, StatusCode, header::HeaderMap};

use crate::types::{CheckDetails, ServiceCategory, ServiceCheckGoal, ServiceOutcome, TargetMeta, UnlockItem};
use crate::utils::{
    classify_common_status, details_with_http, elapsed_ms, fetch_bounded, is_geo_blocked_text, is_login_page_body,
    is_login_redirect,
};

pub(crate) const GEMINI_ID: &str = "builtin:gemini";
pub(crate) const GEMINI_NAME: &str = "Gemini";
const BLOCKED_CODES: [&str; 9] = ["CHN", "RUS", "BLR", "CUB", "IRN", "PRK", "SYR", "HKG", "MAC"];
const REGION_MARKER: &str = ",2,1,200,\"";

pub(crate) const GEMINI_META: TargetMeta<'static> = TargetMeta {
    id: GEMINI_ID,
    name: GEMINI_NAME,
    category: ServiceCategory::Ai,
    goal: ServiceCheckGoal::FeatureAvailability,
    scope: "Gemini web region & availability marker",
};

pub(super) async fn check_gemini(client: &Client) -> UnlockItem {
    let started = Instant::now();
    let fetched = match fetch_bounded(client, "https://gemini.google.com").await {
        Ok(fetched) => fetched,
        Err((outcome, detail)) => {
            return UnlockItem::finish(
                GEMINI_META,
                outcome,
                details_with_http(started, None, None, detail, None),
            );
        }
    };

    let lower = fetched.body.to_ascii_lowercase();
    let code = extract_region_code(&fetched.body);
    let region = code.map(UnlockItem::region_label);
    let (outcome, detail, retry_after) = classify_response(
        fetched.status,
        &fetched.headers,
        &lower,
        code,
        is_login_redirect(&fetched.final_url),
    );

    UnlockItem::finish(
        GEMINI_META,
        outcome,
        CheckDetails {
            region,
            latency_ms: Some(elapsed_ms(started)),
            evidence_detail: Some(detail.to_string()),
            retry_after_secs: retry_after,
            http_status: Some(fetched.status.as_u16()),
            ..Default::default()
        },
    )
}

fn extract_region_code(body: &str) -> Option<&str> {
    body.split_once(REGION_MARKER)
        .and_then(|(_, rest)| rest.get(..3))
        .filter(|code| code.bytes().all(|c| c.is_ascii_uppercase()))
}

pub(crate) fn classify_response(
    status: StatusCode,
    headers: &HeaderMap,
    lower_body: &str,
    region_code: Option<&str>,
    login_redirect: bool,
) -> (ServiceOutcome, &'static str, Option<u32>) {
    if let Some(common) = classify_common_status(status, headers, lower_body) {
        return common;
    }
    if is_geo_blocked_text(lower_body) {
        return (
            ServiceOutcome::Restricted,
            "Gemini reported regional unavailability",
            None,
        );
    }
    if let Some(code) = region_code {
        if BLOCKED_CODES.contains(&code) {
            return (
                ServiceOutcome::Restricted,
                "Gemini region marker belongs to an unsupported region",
                None,
            );
        }
        if status.is_success() && !login_redirect {
            return (
                ServiceOutcome::Available,
                "Gemini returned a supported region marker",
                None,
            );
        }
        return (
            ServiceOutcome::RegionOnly,
            "Only Gemini edge region marker was observed",
            None,
        );
    }
    if login_redirect || is_login_page_body(status, lower_body) {
        return (
            ServiceOutcome::LoginRequired,
            "Gemini redirected to a login gate without availability evidence",
            None,
        );
    }
    if status.is_success() && lower_body.contains("gemini") {
        // Plain page load without the region/availability marker only proves reachability, not confirmed feature access.
        return (
            ServiceOutcome::RegionOnly,
            "Gemini page loaded without explicit region/availability marker",
            None,
        );
    }
    (
        ServiceOutcome::ErrorNetwork,
        "Gemini response lacked expected availability evidence",
        None,
    )
}
