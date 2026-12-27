use std::time::Instant;

use reqwest::{Client, StatusCode, Url, header::HeaderMap};

use crate::types::{CheckDetails, ServiceCategory, ServiceCheckGoal, ServiceOutcome, TargetMeta, UnlockItem};
use crate::utils::{
    classify_common_status, default_timeout, details_with_http, elapsed_ms, fetch_bounded, is_geo_blocked_text,
    is_login_page_body, is_login_redirect,
};

pub(crate) fn validate_custom_target(name: &str, url: &str) -> Result<(String, Url), String> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        return Err("Target name cannot be empty".to_string());
    }

    let trimmed_url = url.trim();
    if trimmed_url.is_empty() {
        return Err("Target URL cannot be empty".to_string());
    }

    let normalized_url = if trimmed_url.contains("://") {
        trimmed_url.to_string()
    } else {
        format!("https://{trimmed_url}")
    };

    let parsed = Url::parse(&normalized_url).map_err(|_| "Invalid target URL".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only HTTP and HTTPS URLs are supported".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Target URL must not include a username or password".to_string());
    }
    if parsed.host_str().is_none() {
        return Err("Target URL must include a valid host".to_string());
    }

    Ok((trimmed_name.to_string(), parsed))
}

pub(crate) fn classify_custom_response(
    status: StatusCode,
    headers: &HeaderMap,
    body: &str,
    login_redirect: bool,
) -> (ServiceOutcome, &'static str, Option<u32>, Option<&'static str>) {
    let lower = body.to_ascii_lowercase();

    if let Some((outcome, detail, retry_after)) = classify_common_status(status, headers, &lower) {
        return (outcome, detail, retry_after, None);
    }

    if is_geo_blocked_text(&lower) {
        return (
            ServiceOutcome::Restricted,
            "Explicit regional restriction text detected",
            None,
            Some("Unsupported Country/Region"),
        );
    }

    if login_redirect || is_login_page_body(status, &lower) {
        return (
            ServiceOutcome::LoginRequired,
            "Target redirected to a login gate",
            None,
            None,
        );
    }

    if status.is_success() || status.is_redirection() {
        // Generic URL probes only prove web reachability, never feature availability.
        return (
            ServiceOutcome::WebReachable,
            "Target webpage responded with HTTP 2xx (reachability only)",
            None,
            None,
        );
    }

    (
        ServiceOutcome::ErrorNetwork,
        "Target returned a non-success HTTP status",
        None,
        None,
    )
}

pub async fn check_custom_unlock_item_with_id(
    client: &Client,
    id: &str,
    name: &str,
    url: &str,
) -> Result<UnlockItem, String> {
    let (trimmed_name, parsed_url) = validate_custom_target(name, url)?;
    let target_id = if id.trim().is_empty() {
        format!("custom:{}", trimmed_name.to_ascii_lowercase())
    } else {
        id.trim().to_string()
    };
    let meta = TargetMeta {
        id: &target_id,
        name: &trimmed_name,
        category: ServiceCategory::Custom,
        goal: ServiceCheckGoal::WebReachability,
        scope: "Custom URL web reachability check",
    };

    let started = Instant::now();
    let check = async {
        let fetched = match fetch_bounded(client, parsed_url.as_str()).await {
            Ok(fetched) => fetched,
            Err((outcome, detail)) => {
                return UnlockItem::finish(meta, outcome, details_with_http(started, None, None, detail, None));
            }
        };

        let (outcome, detail, retry_after, status_override) = classify_custom_response(
            fetched.status,
            &fetched.headers,
            &fetched.body,
            is_login_redirect(&fetched.final_url),
        );
        let detail_text = if fetched.truncated {
            format!("{detail} (body truncated at 512 KiB)")
        } else {
            detail.to_string()
        };
        UnlockItem::finish(
            meta,
            outcome,
            CheckDetails {
                latency_ms: Some(elapsed_ms(started)),
                evidence_detail: Some(detail_text),
                retry_after_secs: retry_after,
                http_status: Some(fetched.status.as_u16()),
                status_override,
                ..Default::default()
            },
        )
    };

    Ok(tokio::time::timeout(default_timeout(), check)
        .await
        .unwrap_or_else(|_| {
            UnlockItem::finish(
                meta,
                ServiceOutcome::ErrorTimeout,
                details_with_http(started, None, None, "Custom check timed out (15s)", None),
            )
        }))
}

pub async fn check_custom_unlock_item(client: &Client, name: &str, url: &str) -> Result<UnlockItem, String> {
    check_custom_unlock_item_with_id(client, "", name, url).await
}
