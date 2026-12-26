use std::error::Error as StdError;
use std::time::{Duration, Instant};

use chrono::{DateTime, Local, Utc};
use reqwest::{Client, Response, StatusCode, Url, header::HeaderMap};

use std::net::IpAddr;
use std::str::FromStr as _;

use super::types::{CheckDetails, ServiceExitFamily, ServiceOutcome};

pub const STATUS_FAILED_TLS: &str = "Failed (TLS Certificate)";
pub const MAX_RESPONSE_BODY_BYTES: usize = 512 * 1024;
pub const MAX_REDIRECTS: usize = 5;

pub(crate) fn get_local_date_string() -> String {
    let now = Local::now();
    now.format("%Y-%m-%d %H:%M:%S").to_string()
}

pub(crate) fn get_unix_millis() -> i64 {
    Utc::now().timestamp_millis()
}

pub(crate) fn elapsed_ms(started: Instant) -> u32 {
    started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32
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

fn is_dns_error(err: &reqwest::Error) -> bool {
    let mut source: Option<&(dyn StdError + 'static)> = err.source();
    while let Some(error) = source {
        let display = error.to_string().to_ascii_lowercase();
        if [
            "failed to lookup address",
            "no such host",
            "name or service not known",
            "temporary failure in name resolution",
            "dns error",
            "nodename nor servname",
        ]
        .iter()
        .any(|marker| display.contains(marker))
        {
            return true;
        }
        source = error.source();
    }
    false
}

fn redirect_policy_reason(err: &reqwest::Error) -> Option<&'static str> {
    let mut source: Option<&(dyn StdError + 'static)> = err.source();
    while let Some(error) = source {
        let display = error.to_string().to_ascii_lowercase();
        if display.contains("https downgrade") {
            return Some("Blocked HTTPS to HTTP redirect downgrade");
        }
        if display.contains("credentials in redirect") {
            return Some("Blocked redirect URL containing embedded credentials");
        }
        if display.contains("unsupported redirect scheme") {
            return Some("Blocked redirect to non-HTTP(S) scheme");
        }
        if display.contains("too many redirects") {
            return Some("Exceeded maximum redirect hops (5)");
        }
        source = error.source();
    }
    None
}

pub(crate) fn classify_transport_error(err: &reqwest::Error) -> (ServiceOutcome, &'static str) {
    if is_tls_certificate_error(err) {
        return (
            ServiceOutcome::ErrorTls,
            "TLS certificate or hostname verification failed",
        );
    }
    if err.is_timeout() {
        return (ServiceOutcome::ErrorTimeout, "Request timed out");
    }
    if let Some(reason) = redirect_policy_reason(err) {
        return (ServiceOutcome::ErrorNetwork, reason);
    }
    if err.is_redirect() {
        return (
            ServiceOutcome::ErrorNetwork,
            "Redirect limit exceeded or invalid redirect",
        );
    }
    if is_dns_error(err) {
        return (ServiceOutcome::ErrorDns, "DNS resolution failed");
    }
    (ServiceOutcome::ErrorNetwork, "Network connection failed")
}

pub(crate) fn parse_retry_after_secs(headers: &HeaderMap) -> Option<u32> {
    let raw = headers.get(reqwest::header::RETRY_AFTER)?.to_str().ok()?.trim();
    if raw.is_empty() {
        return None;
    }
    if let Ok(seconds) = raw.parse::<u64>() {
        return Some(seconds.min(u64::from(u32::MAX)) as u32);
    }
    let dt = DateTime::parse_from_rfc2822(raw).ok()?;
    let diff = dt.with_timezone(&Utc).signed_duration_since(Utc::now()).num_seconds();
    Some(diff.max(0).min(i64::from(u32::MAX)) as u32)
}

pub(crate) fn is_challenge_response(status: StatusCode, headers: &HeaderMap, lower_body: &str) -> bool {
    let cf_mitigated = headers
        .get("cf-mitigated")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|val| val.eq_ignore_ascii_case("challenge"));
    let aws_waf_challenge = headers
        .get("x-amzn-waf-action")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|val| {
            let lower = val.to_ascii_lowercase();
            lower.contains("challenge") || lower.contains("captcha")
        });
    if cf_mitigated || aws_waf_challenge {
        return true;
    }

    let body_markers = [
        "just a moment...",
        "<title>just a moment",
        "attention required! | cloudflare",
        "checking your browser before accessing",
        "verify you are human",
        "cf-turnstile",
        "__cf_chl_opt",
        "cdn-cgi/challenge-platform",
        "g-recaptcha",
        "hcaptcha",
    ];
    if body_markers.iter().any(|marker| lower_body.contains(marker)) {
        return true;
    }

    matches!(status, StatusCode::FORBIDDEN | StatusCode::SERVICE_UNAVAILABLE)
        && (lower_body.contains("just a moment") || lower_body.contains("attention required"))
}

pub(crate) fn is_geo_blocked_text(lower_body: &str) -> bool {
    [
        "not available in your country",
        "not available in your region",
        "not available in your location",
        "not available in your state",
        "not supported in your country",
        "not currently available in your location",
        "isn't currently supported in your country",
        "unsupported_country",
        "app unavailable",
        "service is unavailable in your region",
    ]
    .iter()
    .any(|marker| lower_body.contains(marker))
}

pub(crate) fn is_login_redirect(url: &Url) -> bool {
    let path = url.path().to_ascii_lowercase();
    path.contains("/login")
        || path.contains("/signin")
        || path.contains("/sign-in")
        || path.contains("/auth/")
        || path.starts_with("/oauth")
}

pub(crate) fn is_login_page_body(status: StatusCode, lower_body: &str) -> bool {
    if status == StatusCode::UNAUTHORIZED {
        return true;
    }
    lower_body.contains("type=\"password\"")
        || lower_body.contains("type='password'")
        || lower_body.contains("sign in to continue")
        || lower_body.contains("please log in")
        || lower_body.contains("please sign in")
}

pub(crate) struct FetchedResponse {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub final_url: Url,
    pub body: String,
    pub truncated: bool,
}

/// Reads at most `MAX_RESPONSE_BODY_BYTES` from the response stream so oversized
/// payloads cannot exhaust memory.
pub(crate) async fn read_bounded_body(
    mut response: Response,
    max_bytes: usize,
) -> Result<(String, bool), reqwest::Error> {
    let mut buffer = Vec::new();
    let mut truncated = false;

    while let Some(chunk) = response.chunk().await? {
        let remaining = max_bytes.saturating_sub(buffer.len());
        if remaining == 0 {
            truncated = true;
            break;
        }
        if chunk.len() > remaining {
            buffer.extend_from_slice(&chunk[..remaining]);
            truncated = true;
            break;
        }
        buffer.extend_from_slice(&chunk);
    }

    Ok((String::from_utf8_lossy(&buffer).into_owned(), truncated))
}

pub(crate) async fn fetch_bounded(
    client: &Client,
    url: &str,
) -> Result<FetchedResponse, (ServiceOutcome, &'static str)> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|err| classify_transport_error(&err))?;
    read_response_bounded(response).await
}

pub(crate) async fn read_response_bounded(
    response: Response,
) -> Result<FetchedResponse, (ServiceOutcome, &'static str)> {
    let status = response.status();
    let headers = response.headers().clone();
    let final_url = response.url().clone();
    let (body, truncated) = read_bounded_body(response, MAX_RESPONSE_BODY_BYTES)
        .await
        .map_err(|err| classify_transport_error(&err))?;
    Ok(FetchedResponse {
        status,
        headers,
        final_url,
        body,
        truncated,
    })
}

pub(crate) struct TraceObservation {
    pub loc: Option<String>,
    pub ip: Option<String>,
    pub family: ServiceExitFamily,
}

pub(crate) fn parse_trace_body(body: &str) -> TraceObservation {
    let loc = body
        .lines()
        .find_map(|line| line.strip_prefix("loc="))
        .map(|value| value.trim().to_ascii_uppercase())
        .filter(|value| !value.is_empty());

    let parsed_ip = body
        .lines()
        .find_map(|line| line.strip_prefix("ip="))
        .and_then(|value| IpAddr::from_str(value.trim()).ok())
        .filter(|addr| !addr.is_loopback() && !addr.is_unspecified());

    match parsed_ip {
        Some(IpAddr::V4(addr)) => TraceObservation {
            loc,
            ip: Some(addr.to_string()),
            family: ServiceExitFamily::Ipv4,
        },
        Some(IpAddr::V6(addr)) => TraceObservation {
            loc,
            ip: Some(addr.to_string()),
            family: ServiceExitFamily::Ipv6,
        },
        None => TraceObservation {
            loc,
            ip: None,
            family: ServiceExitFamily::Unknown,
        },
    }
}

pub(crate) async fn get_trace_location_checked(
    client: &Client,
    url: &str,
) -> Result<(TraceObservation, u16), (ServiceOutcome, &'static str, Option<u16>)> {
    let fetched = fetch_bounded(client, url)
        .await
        .map_err(|(outcome, detail)| (outcome, detail, None))?;
    if !fetched.status.is_success() {
        let status_code = fetched.status.as_u16();
        let outcome = if fetched.status == StatusCode::TOO_MANY_REQUESTS {
            ServiceOutcome::RateLimited
        } else {
            ServiceOutcome::ErrorNetwork
        };
        return Err((
            outcome,
            "Edge trace endpoint returned non-2xx status",
            Some(status_code),
        ));
    }
    Ok((parse_trace_body(&fetched.body), fetched.status.as_u16()))
}

pub(crate) fn extract_quoted_field<'a>(body: &'a str, key: &str) -> Option<&'a str> {
    let (_, rest) = body.split_once(&format!(r#""{key}""#))?;
    let value = rest.split_once(':')?.1.trim_start();
    let value = value.strip_prefix('"')?;

    Some(value.split_once('"')?.0)
}

pub(crate) fn classify_common_status(
    status: StatusCode,
    headers: &HeaderMap,
    lower_body: &str,
) -> Option<(ServiceOutcome, &'static str, Option<u32>)> {
    if is_challenge_response(status, headers, lower_body) {
        return Some((
            ServiceOutcome::Challenge,
            "Verification/anti-bot challenge page detected",
            None,
        ));
    }
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Some((
            ServiceOutcome::RateLimited,
            "Rate limited (HTTP 429)",
            parse_retry_after_secs(headers),
        ));
    }
    if status == StatusCode::UNAVAILABLE_FOR_LEGAL_REASONS {
        return Some((
            ServiceOutcome::Restricted,
            "Restricted for legal or regional reasons (HTTP 451)",
            None,
        ));
    }
    if status == StatusCode::UNAUTHORIZED {
        return Some((
            ServiceOutcome::LoginRequired,
            "Authentication required (HTTP 401)",
            None,
        ));
    }
    if status == StatusCode::FORBIDDEN {
        return Some((
            ServiceOutcome::Forbidden,
            "Access denied (HTTP 403) without explicit regional restriction",
            None,
        ));
    }
    None
}

pub(crate) fn details_with_http(
    started: Instant,
    http_status: Option<u16>,
    region: Option<String>,
    evidence_detail: impl Into<String>,
    retry_after_secs: Option<u32>,
) -> CheckDetails {
    CheckDetails {
        region,
        latency_ms: Some(elapsed_ms(started)),
        evidence_detail: Some(evidence_detail.into()),
        retry_after_secs,
        http_status,
        ..Default::default()
    }
}

pub(crate) fn redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            return attempt.error("too many redirects");
        }
        let next = attempt.url();
        if !matches!(next.scheme(), "http" | "https") {
            return attempt.error("unsupported redirect scheme");
        }
        if !next.username().is_empty() || next.password().is_some() {
            return attempt.error("credentials in redirect URL");
        }
        if let Some(prev) = attempt.previous().last()
            && prev.scheme() == "https"
            && next.scheme() == "http"
        {
            return attempt.error("https downgrade forbidden");
        }
        attempt.follow()
    })
}

pub(crate) const fn default_timeout() -> Duration {
    Duration::from_secs(15)
}
