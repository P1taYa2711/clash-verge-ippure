use reqwest::{Client, StatusCode};

use crate::utils::{classify_request_error, classify_restricted_status};

use super::UnlockItem;

pub(crate) const PORNHUB_NAME: &str = "Pornhub";
const PORNHUB_URL: &str = "https://www.pornhub.com/";

pub(super) async fn check_pornhub(client: &Client) -> UnlockItem {
    let response = match client.get(PORNHUB_URL).send().await {
        Ok(response) => response,
        Err(error) => return UnlockItem::checked(PORNHUB_NAME, classify_request_error(&error, "Failed"), None),
    };

    let status = response.status();
    let body = response.text().await.unwrap_or_default();

    UnlockItem::checked(PORNHUB_NAME, classify_response(status, &body), None)
}

pub(crate) fn classify_response(status: StatusCode, body: &str) -> &'static str {
    let lower = body.to_ascii_lowercase();
    if [
        "not available in your state",
        "not available in your location",
        "not available in your country",
        "access to pornhub has been disabled",
        "disabled access to our website",
        "pornhub is blocked",
        "elected officials in",
        "age verification law",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
    {
        return "Unsupported Country/Region";
    }

    if let Some(restricted) = classify_restricted_status(status) {
        return restricted;
    }

    "Yes"
}
