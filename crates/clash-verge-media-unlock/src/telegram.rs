use std::time::Instant;

use reqwest::{Client, StatusCode, header::HeaderMap};

use crate::types::{CheckDetails, ServiceCategory, ServiceCheckGoal, ServiceOutcome, TargetMeta, UnlockItem};
use crate::utils::{
    classify_common_status, details_with_http, elapsed_ms, fetch_bounded, is_geo_blocked_text, is_login_page_body,
    is_login_redirect,
};

pub(crate) const TELEGRAM_ID: &str = "builtin:telegram";
pub(crate) const TELEGRAM_NAME: &str = "Telegram";
const TELEGRAM_URLS: [&str; 2] = ["https://web.telegram.org/", "https://telegram.org/"];

pub(crate) const TELEGRAM_META: TargetMeta<'static> = TargetMeta {
    id: TELEGRAM_ID,
    name: TELEGRAM_NAME,
    category: ServiceCategory::Social,
    goal: ServiceCheckGoal::FeatureAvailability,
    scope: "Telegram Web / official site availability",
};

pub(super) async fn check_telegram(client: &Client) -> UnlockItem {
    let started = Instant::now();
    let mut last_outcome = ServiceOutcome::ErrorNetwork;
    let mut last_detail = "Telegram endpoints unreachable";
    let mut last_http_status: Option<u16> = None;
    let mut last_retry_after: Option<u32> = None;

    for url in TELEGRAM_URLS {
        let fetched = match fetch_bounded(client, url).await {
            Ok(fetched) => fetched,
            Err((outcome, detail)) => {
                if outcome == ServiceOutcome::ErrorTls || last_outcome != ServiceOutcome::ErrorTls {
                    last_outcome = outcome;
                    last_detail = detail;
                }
                continue;
            }
        };

        last_http_status = Some(fetched.status.as_u16());
        let (outcome, detail, retry_after) = classify_response(
            fetched.status,
            &fetched.headers,
            &fetched.body,
            is_login_redirect(&fetched.final_url),
        );
        if matches!(
            outcome,
            ServiceOutcome::Available
                | ServiceOutcome::Restricted
                | ServiceOutcome::Challenge
                | ServiceOutcome::RateLimited
        ) {
            return UnlockItem::finish(
                TELEGRAM_META,
                outcome,
                CheckDetails {
                    latency_ms: Some(elapsed_ms(started)),
                    evidence_detail: Some(detail.to_string()),
                    retry_after_secs: retry_after,
                    http_status: Some(fetched.status.as_u16()),
                    ..Default::default()
                },
            );
        }
        last_outcome = outcome;
        last_detail = detail;
        last_retry_after = retry_after;
    }

    UnlockItem::finish(
        TELEGRAM_META,
        last_outcome,
        details_with_http(started, last_http_status, None, last_detail, last_retry_after),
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
    if is_geo_blocked_text(&lower) {
        return (
            ServiceOutcome::Restricted,
            "Telegram reported regional unavailability",
            None,
        );
    }
    if login_redirect || is_login_page_body(status, &lower) {
        return (
            ServiceOutcome::LoginRequired,
            "Telegram redirected to a login gate",
            None,
        );
    }
    if status.is_success() && lower.contains("telegram") {
        return (
            ServiceOutcome::Available,
            "Telegram web endpoint responded with valid page marker",
            None,
        );
    }
    (
        ServiceOutcome::ErrorNetwork,
        "Telegram response lacked expected page marker",
        None,
    )
}
