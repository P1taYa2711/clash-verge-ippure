use std::time::Instant;

use reqwest::{Client, StatusCode, header::COOKIE, header::HeaderMap};

use crate::types::{CheckDetails, ServiceCategory, ServiceCheckGoal, ServiceOutcome, TargetMeta, UnlockItem};
use crate::utils::{
    classify_common_status, classify_transport_error, details_with_http, elapsed_ms, extract_quoted_field,
    is_geo_blocked_text, is_login_page_body, is_login_redirect, read_response_bounded,
};

pub(crate) const YOUTUBE_ID: &str = "builtin:youtube";
pub(crate) const YOUTUBE_NAME: &str = "YouTube";
const YOUTUBE_URL: &str = "https://www.youtube.com/?hl=en";
const CONSENT_COOKIE: &str = "SOCS=CAI; CONSENT=YES+cb.20210328-17-p0.en+FX+999";

pub(crate) const YOUTUBE_META: TargetMeta<'static> = TargetMeta {
    id: YOUTUBE_ID,
    name: YOUTUBE_NAME,
    category: ServiceCategory::Media,
    goal: ServiceCheckGoal::FeatureAvailability,
    scope: "YouTube web player & region metadata",
};

pub(super) async fn check_youtube(client: &Client) -> UnlockItem {
    let started = Instant::now();
    let response = match client.get(YOUTUBE_URL).header(COOKIE, CONSENT_COOKIE).send().await {
        Ok(response) => response,
        Err(error) => {
            let (outcome, detail) = classify_transport_error(&error);
            return UnlockItem::finish(
                YOUTUBE_META,
                outcome,
                details_with_http(started, None, None, detail, None),
            );
        }
    };

    let fetched = match read_response_bounded(response).await {
        Ok(fetched) => fetched,
        Err((outcome, detail)) => {
            return UnlockItem::finish(
                YOUTUBE_META,
                outcome,
                details_with_http(started, None, None, detail, None),
            );
        }
    };

    let region = extract_region(&fetched.body).map(|code| UnlockItem::region_label(&code));
    let (outcome, detail, retry_after) = determine_status(
        fetched.status,
        &fetched.headers,
        &fetched.body,
        is_login_redirect(&fetched.final_url),
    );

    UnlockItem::finish(
        YOUTUBE_META,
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

pub(crate) fn determine_status(
    status: StatusCode,
    headers: &HeaderMap,
    body: &str,
    login_redirect: bool,
) -> (ServiceOutcome, &'static str, Option<u32>) {
    let lower = body.to_ascii_lowercase();
    if let Some(common) = classify_common_status(status, headers, &lower) {
        return common;
    }
    if is_geo_blocked_text(&lower) || lower.contains("youtube is not available in your country") {
        return (
            ServiceOutcome::Restricted,
            "YouTube reported regional unavailability",
            None,
        );
    }
    if login_redirect || is_login_page_body(status, &lower) {
        return (
            ServiceOutcome::LoginRequired,
            "YouTube redirected to a login gate",
            None,
        );
    }
    if status.is_success() && ["ytcfg", "ytinitialdata"].iter().any(|text| lower.contains(text)) {
        return (
            ServiceOutcome::Available,
            "YouTube returned player config metadata without restriction",
            None,
        );
    }
    if status.is_success() && lower.contains("youtube") {
        return (
            ServiceOutcome::RegionOnly,
            "YouTube page loaded without player config evidence",
            None,
        );
    }
    (
        ServiceOutcome::ErrorNetwork,
        "YouTube response lacked expected availability evidence",
        None,
    )
}

fn extract_region(body: &str) -> Option<String> {
    ["GL", "countryCode", "country_code"]
        .iter()
        .find_map(|key| extract_quoted_field(body, key))
        .or_else(|| extract_country_code(body))
        .map(str::to_ascii_uppercase)
}

fn extract_country_code(body: &str) -> Option<&str> {
    let rest = body
        .split_once(r#"id="country-code""#)
        .or_else(|| body.split_once("id='country-code'"))?
        .1;

    let value = rest.split_once('>')?.1.split_once('<')?.0.trim();

    (!value.is_empty()).then_some(value)
}
