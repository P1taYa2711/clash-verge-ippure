use reqwest::{Client, StatusCode, header::COOKIE};

use crate::utils::{classify_request_error, extract_quoted_field};

use super::UnlockItem;

pub(crate) const YOUTUBE_NAME: &str = "YouTube";
const YOUTUBE_URL: &str = "https://www.youtube.com/?hl=en";
const CONSENT_COOKIE: &str = "SOCS=CAI; CONSENT=YES+cb.20210328-17-p0.en+FX+999";

pub(super) async fn check_youtube(client: &Client) -> UnlockItem {
    let response = match client.get(YOUTUBE_URL).header(COOKIE, CONSENT_COOKIE).send().await {
        Ok(response) => response,
        Err(error) => return UnlockItem::checked(YOUTUBE_NAME, classify_request_error(&error, "Failed"), None),
    };

    let status = response.status();
    let Ok(body) = response.text().await else {
        return UnlockItem::checked(YOUTUBE_NAME, "Failed", None);
    };

    let region = extract_region(&body).map(|code| UnlockItem::region_label(&code));

    UnlockItem::checked(YOUTUBE_NAME, determine_status(status, &body), region)
}

pub(crate) fn determine_status(status: StatusCode, body: &str) -> &'static str {
    let lower = body.to_ascii_lowercase();

    if matches!(
        status,
        StatusCode::FORBIDDEN | StatusCode::UNAVAILABLE_FOR_LEGAL_REASONS
    ) || [
        "youtube is not available in your country",
        "not available in your country",
        "not available in your region",
    ]
    .iter()
    .any(|text| lower.contains(text))
    {
        return "No";
    }

    if status.is_success()
        && ["youtube", "ytcfg", "ytinitialdata"]
            .iter()
            .any(|text| lower.contains(text))
    {
        "Yes"
    } else {
        "Failed"
    }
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
