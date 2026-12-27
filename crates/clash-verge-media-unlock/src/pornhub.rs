use std::time::Instant;

use reqwest::{Client, StatusCode, header::HeaderMap};

use crate::types::{CheckDetails, ServiceCategory, ServiceCheckGoal, ServiceOutcome, TargetMeta, UnlockItem};
use crate::utils::{
    classify_common_status, details_with_http, elapsed_ms, fetch_bounded, is_geo_blocked_text, is_login_page_body,
    is_login_redirect,
};

pub(crate) const PORNHUB_ID: &str = "builtin:pornhub";
pub(crate) const PORNHUB_NAME: &str = "Pornhub";
const PORNHUB_URL: &str = "https://www.pornhub.com/";

pub(crate) const PORNHUB_META: TargetMeta<'static> = TargetMeta {
    id: PORNHUB_ID,
    name: PORNHUB_NAME,
    category: ServiceCategory::Media,
    goal: ServiceCheckGoal::FeatureAvailability,
    scope: "Pornhub regional restriction & page check",
};

pub(super) async fn check_pornhub(client: &Client) -> UnlockItem {
    let started = Instant::now();
    let fetched = match fetch_bounded(client, PORNHUB_URL).await {
        Ok(fetched) => fetched,
        Err((outcome, detail)) => {
            return UnlockItem::finish(
                PORNHUB_META,
                outcome,
                details_with_http(started, None, None, detail, None),
            );
        }
    };

    let (outcome, detail, retry_after, status_override) = classify_response(
        fetched.status,
        &fetched.headers,
        &fetched.body,
        is_login_redirect(&fetched.final_url),
    );
    UnlockItem::finish(
        PORNHUB_META,
        outcome,
        CheckDetails {
            latency_ms: Some(elapsed_ms(started)),
            evidence_detail: Some(detail.to_string()),
            retry_after_secs: retry_after,
            http_status: Some(fetched.status.as_u16()),
            status_override,
            ..Default::default()
        },
    )
}

pub(crate) fn classify_response(
    status: StatusCode,
    headers: &HeaderMap,
    body: &str,
    login_redirect: bool,
) -> (ServiceOutcome, &'static str, Option<u32>, Option<&'static str>) {
    let lower = body.to_ascii_lowercase();
    if [
        "access to pornhub has been disabled",
        "disabled access to our website",
        "pornhub is blocked",
        "elected officials in",
        "age verification law",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
        || is_geo_blocked_text(&lower)
    {
        return (
            ServiceOutcome::Restricted,
            "Regional or age-verification access restriction detected",
            None,
            Some("Unsupported Country/Region"),
        );
    }
    if let Some((out, msg, retry)) = classify_common_status(status, headers, &lower) {
        return (out, msg, retry, None);
    }
    if login_redirect || is_login_page_body(status, &lower) {
        return (
            ServiceOutcome::LoginRequired,
            "Authentication gate detected",
            None,
            None,
        );
    }
    if status.is_success() && lower.contains("pornhub") {
        return (
            ServiceOutcome::Available,
            "Pornhub page responded without regional restriction markers",
            None,
            None,
        );
    }
    (
        ServiceOutcome::ErrorNetwork,
        "Pornhub response lacked expected availability evidence",
        None,
        None,
    )
}
