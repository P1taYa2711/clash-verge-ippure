use std::error::Error as StdError;

use chrono::Local;
use reqwest::{Client, StatusCode};

pub const STATUS_FAILED_TLS: &str = "Failed (TLS Certificate)";

pub(crate) fn get_local_date_string() -> String {
    let now = Local::now();
    now.format("%Y-%m-%d %H:%M:%S").to_string()
}

pub(crate) fn country_code_to_emoji(country_code: &str) -> String {
    let uc = country_code.to_ascii_uppercase();

    match uc.len() {
        2 => {
            if rust_iso3166::from_alpha2(&uc).is_none() {
                return String::new();
            }
            alpha2_to_emoji(&uc)
        }
        3 => {
            // Regional indicators require the alpha-2 form.
            match rust_iso3166::from_alpha3(&uc) {
                Some(c) => {
                    let alpha2 = c.alpha2.to_ascii_uppercase();
                    alpha2_to_emoji(&alpha2)
                }
                None => String::new(),
            }
        }
        _ => String::new(),
    }
}

fn alpha2_to_emoji(alpha2: &str) -> String {
    let bytes = alpha2.as_bytes();
    let c1 = 0x1F1E6 + (bytes[0] as u32) - ('A' as u32);
    let c2 = 0x1F1E6 + (bytes[1] as u32) - ('A' as u32);
    char::from_u32(c1)
        .and_then(|x| char::from_u32(c2).map(|y| format!("{x}{y}")))
        .unwrap_or_default()
}

/// Inspects only the underlying transport error sources (skipping the outer `reqwest::Error`
/// URL wrapper) so URL text cannot spoof a TLS classification.
pub(crate) fn is_tls_certificate_error(err: &reqwest::Error) -> bool {
    let mut source: Option<&(dyn StdError + 'static)> = err.source();
    while let Some(error) = source {
        let display = error.to_string().to_ascii_lowercase();
        let debug = format!("{error:?}").to_ascii_lowercase();
        if [
            "invalid peer certificate",
            "invalidcertificate",
            "invalid certificate",
            "unknownissuer",
            "unknown issuer",
            "notvalidforname",
            "not valid for name",
            "notvalidbefore",
            "notvalidafter",
            "hostname mismatch",
            "badcertificate",
            "bad certificate",
            "certificateunknown",
            "certificate expired",
            "expired",
            "self-signed",
            "self signed",
            "not trusted",
            "certificate verifier",
            "cert",
            "tls handshake",
        ]
        .iter()
        .any(|marker| display.contains(marker) || debug.contains(marker))
        {
            return true;
        }
        source = error.source();
    }
    false
}

pub(crate) fn classify_request_error(err: &reqwest::Error, fallback_status: &'static str) -> &'static str {
    if is_tls_certificate_error(err) {
        STATUS_FAILED_TLS
    } else {
        fallback_status
    }
}

pub(crate) async fn get_text_checked(client: &Client, url: &str) -> Result<String, &'static str> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|err| classify_request_error(&err, "Failed"))?;
    response
        .text()
        .await
        .map_err(|err| classify_request_error(&err, "Failed"))
}

pub(crate) async fn get_trace_location_checked(client: &Client, url: &str) -> Result<Option<String>, &'static str> {
    let body = get_text_checked(client, url).await?;
    Ok(body
        .lines()
        .find_map(|line| line.strip_prefix("loc="))
        .map(str::to_owned))
}

pub(crate) fn extract_quoted_field<'a>(body: &'a str, key: &str) -> Option<&'a str> {
    let (_, rest) = body.split_once(&format!(r#""{key}""#))?;
    let value = rest.split_once(':')?.1.trim_start();
    let value = value.strip_prefix('"')?;

    Some(value.split_once('"')?.0)
}

pub(crate) fn classify_restricted_status(status: StatusCode) -> Option<&'static str> {
    if matches!(
        status,
        StatusCode::FORBIDDEN | StatusCode::UNAVAILABLE_FOR_LEGAL_REASONS
    ) {
        Some("No")
    } else if !status.is_success() {
        Some("Failed")
    } else {
        None
    }
}
