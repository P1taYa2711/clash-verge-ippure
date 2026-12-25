use std::time::Duration;

use reqwest::{Client, StatusCode, Url};

use crate::utils::classify_request_error;

use super::UnlockItem;

const CUSTOM_CHECK_TIMEOUT: Duration = Duration::from_secs(15);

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

pub(crate) fn classify_custom_response(status: StatusCode, cf_mitigated: Option<&str>, body: &str) -> &'static str {
    let lower = body.to_ascii_lowercase();

    if cf_mitigated.is_some_and(|val| val.eq_ignore_ascii_case("challenge"))
        || (matches!(status, StatusCode::FORBIDDEN | StatusCode::SERVICE_UNAVAILABLE)
            && [
                "just a moment",
                "attention required! | cloudflare",
                "checking your browser",
            ]
            .iter()
            .any(|marker| lower.contains(marker)))
    {
        return "Risky";
    }

    if matches!(
        status,
        StatusCode::FORBIDDEN | StatusCode::UNAVAILABLE_FOR_LEGAL_REASONS
    ) {
        return "No";
    }

    if status.is_success() || status.is_redirection() {
        if [
            "not available in your country",
            "not available in your region",
            "not available in your location",
            "not available in your state",
            "unsupported_country",
        ]
        .iter()
        .any(|marker| lower.contains(marker))
        {
            return "Unsupported Country/Region";
        }
        return "Yes";
    }

    "Failed"
}

pub async fn check_custom_unlock_item(client: &Client, name: &str, url: &str) -> Result<UnlockItem, String> {
    let (trimmed_name, parsed_url) = validate_custom_target(name, url)?;

    let check = async {
        let response = match client.get(parsed_url).send().await {
            Ok(response) => response,
            Err(error) => {
                let status = classify_request_error(&error, "Failed (Network Connection)");
                return UnlockItem::checked(&trimmed_name, status, None);
            }
        };

        let status = response.status();
        let cf_mitigated = response
            .headers()
            .get("cf-mitigated")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let body = response.text().await.unwrap_or_default();

        let result = classify_custom_response(status, cf_mitigated.as_deref(), &body);
        UnlockItem::checked(&trimmed_name, result, None)
    };

    Ok(tokio::time::timeout(CUSTOM_CHECK_TIMEOUT, check)
        .await
        .unwrap_or_else(|_| UnlockItem::checked(&trimmed_name, "Failed", None)))
}
