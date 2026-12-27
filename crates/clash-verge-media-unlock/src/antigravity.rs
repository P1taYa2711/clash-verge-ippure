use std::time::Instant;

use reqwest::{Client, StatusCode, header::HeaderMap};

use crate::types::{CheckDetails, ServiceCategory, ServiceCheckGoal, ServiceOutcome, TargetMeta, UnlockItem};
use crate::utils::{
    classify_common_status, details_with_http, elapsed_ms, fetch_bounded, is_geo_blocked_text, is_login_page_body,
    is_login_redirect,
};

pub(crate) const ANTIGRAVITY_ID: &str = "builtin:antigravity";
pub(crate) const ANTIGRAVITY_NAME: &str = "Antigravity";
const ANTIGRAVITY_URL: &str = "https://antigravity.google/";

pub(crate) const ANTIGRAVITY_META: TargetMeta<'static> = TargetMeta {
    id: ANTIGRAVITY_ID,
    name: ANTIGRAVITY_NAME,
    category: ServiceCategory::Ai,
    goal: ServiceCheckGoal::FeatureAvailability,
    scope: "Antigravity landing & eligibility notice",
};

pub(super) async fn check_antigravity(client: &Client) -> UnlockItem {
    let started = Instant::now();
    let fetched = match fetch_bounded(client, ANTIGRAVITY_URL).await {
        Ok(fetched) => fetched,
        Err((outcome, detail)) => {
            return UnlockItem::finish(
                ANTIGRAVITY_META,
                outcome,
                details_with_http(started, None, None, detail, None),
            );
        }
    };

    let (outcome, detail, retry_after) = classify_response(
        fetched.status,
        &fetched.headers,
        &fetched.body,
        is_login_redirect(&fetched.final_url),
    );
    UnlockItem::finish(
        ANTIGRAVITY_META,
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
    login_redirect: bool,
) -> (ServiceOutcome, &'static str, Option<u32>) {
    let lower = body.to_ascii_lowercase();
    if let Some(common) = classify_common_status(status, headers, &lower) {
        return common;
    }
    if is_geo_blocked_text(&lower) || lower.contains("account is not eligible for antigravity") {
        return (
            ServiceOutcome::Restricted,
            "Antigravity reported regional or eligibility restriction",
            None,
        );
    }
    if login_redirect || is_login_page_body(status, &lower) {
        return (
            ServiceOutcome::LoginRequired,
            "Antigravity required sign-in without availability evidence",
            None,
        );
    }
    if status.is_success() && lower.contains("antigravity") {
        return (
            ServiceOutcome::Available,
            "Antigravity page responded without restriction markers",
            None,
        );
    }
    (
        ServiceOutcome::ErrorNetwork,
        "Unexpected response from Antigravity",
        None,
    )
}
