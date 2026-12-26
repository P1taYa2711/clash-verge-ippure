use std::time::Instant;

use reqwest::{Client, StatusCode, header::HeaderMap};

use crate::types::{
    CheckDetails, ServiceCategory, ServiceCheckGoal, ServiceExitFamily, ServiceExitProof, ServiceOutcome, TargetMeta,
    UnlockItem,
};
use crate::utils::{
    classify_common_status, elapsed_ms, fetch_bounded, get_trace_location_checked, is_geo_blocked_text,
    is_login_page_body,
};

pub(crate) const CLAUDE_ID: &str = "builtin:claude";
pub(crate) const CLAUDE_NAME: &str = "Claude";
const BLOCKED_CODES: &[&str] = &["AF", "BY", "CN", "CU", "HK", "IR", "KP", "MO", "RU", "SY"];

pub(crate) const CLAUDE_META: TargetMeta<'static> = TargetMeta {
    id: CLAUDE_ID,
    name: CLAUDE_NAME,
    category: ServiceCategory::Ai,
    goal: ServiceCheckGoal::FeatureAvailability,
    scope: "Claude edge region + login gate probe",
};

pub(super) async fn check_claude(client: &Client) -> UnlockItem {
    let started = Instant::now();
    let trace = match get_trace_location_checked(client, "https://claude.ai/cdn-cgi/trace").await {
        Ok((obs, _)) => Some(obs),
        Err((ServiceOutcome::ErrorTls, detail, http_status)) => {
            return UnlockItem::finish(
                CLAUDE_META,
                ServiceOutcome::ErrorTls,
                CheckDetails {
                    latency_ms: Some(elapsed_ms(started)),
                    evidence_detail: Some(detail.to_string()),
                    http_status,
                    ..Default::default()
                },
            );
        }
        Err(_) => None,
    };

    let trace_code = trace.as_ref().and_then(|obs| obs.loc.clone());
    let region = trace_code.as_deref().map(UnlockItem::region_label);
    let is_blocked_region = trace_code.as_deref().is_some_and(|code| BLOCKED_CODES.contains(&code));

    if is_blocked_region {
        let (exit_proof, exit_family, observed_exit_ip) = if let Some(obs) = trace
            && let Some(ip) = obs.ip
        {
            (ServiceExitProof::TargetEchoedIp, obs.family, Some(ip))
        } else {
            (ServiceExitProof::Unconfirmed, ServiceExitFamily::Unknown, None)
        };
        return UnlockItem::finish(
            CLAUDE_META,
            ServiceOutcome::Restricted,
            CheckDetails {
                region,
                latency_ms: Some(elapsed_ms(started)),
                evidence_detail: Some("Claude edge region is in the unsupported list".to_string()),
                exit_proof,
                exit_family,
                observed_exit_ip,
                ..Default::default()
            },
        );
    }

    let fetched = match fetch_bounded(client, "https://claude.ai/login").await {
        Ok(fetched) => fetched,
        Err((err_outcome, detail)) => {
            if err_outcome == ServiceOutcome::ErrorTls {
                return UnlockItem::finish(
                    CLAUDE_META,
                    ServiceOutcome::ErrorTls,
                    CheckDetails {
                        region,
                        latency_ms: Some(elapsed_ms(started)),
                        evidence_detail: Some(detail.to_string()),
                        ..Default::default()
                    },
                );
            }
            let outcome = if trace_code.is_some() {
                ServiceOutcome::RegionOnly
            } else {
                err_outcome
            };
            let msg = if trace_code.is_some() {
                "Only Claude edge region was observed; login endpoint could not confirm access"
            } else {
                detail
            };
            return UnlockItem::finish(
                CLAUDE_META,
                outcome,
                CheckDetails {
                    region,
                    latency_ms: Some(elapsed_ms(started)),
                    evidence_detail: Some(msg.to_string()),
                    ..Default::default()
                },
            );
        }
    };

    let final_path = fetched.final_url.path().to_ascii_lowercase();
    let redirected_to_auth = final_path.contains("/signin")
        || final_path.contains("/sign-in")
        || final_path.contains("/auth/")
        || final_path.starts_with("/oauth");
    let (outcome, detail, retry_after) = classify_login_response(
        fetched.status,
        &fetched.headers,
        &fetched.body,
        trace_code.as_deref(),
        redirected_to_auth,
    );
    // Second request (/login) does not echo an exit IP; leave exit proof Unconfirmed.
    UnlockItem::finish(
        CLAUDE_META,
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

pub(crate) fn classify_login_response(
    status: StatusCode,
    headers: &HeaderMap,
    body: &str,
    trace_code: Option<&str>,
    login_redirect: bool,
) -> (ServiceOutcome, &'static str, Option<u32>) {
    let lower = body.to_ascii_lowercase();
    if let Some(common) = classify_common_status(status, headers, &lower) {
        return common;
    }
    if is_geo_blocked_text(&lower) {
        return (
            ServiceOutcome::Restricted,
            "Claude reported regional unavailability",
            None,
        );
    }
    if trace_code.is_some_and(|code| BLOCKED_CODES.contains(&code)) {
        return (
            ServiceOutcome::Restricted,
            "Claude edge region is in the unsupported list",
            None,
        );
    }
    if status.is_success() {
        // Explicit app-shell evidence combined with a non-blocked edge region confirms access;
        // trace-only or bare login page alone must NOT report Available.
        let has_login_form = is_login_page_body(status, &lower);
        let has_app_marker = lower.contains("claude")
            && (lower.contains("anthropic") || lower.contains("continue with google") || lower.contains("__next"));
        if has_app_marker && trace_code.is_some() && !has_login_form {
            return (
                ServiceOutcome::Available,
                "Claude app responded for a supported edge region without restriction",
                None,
            );
        }
        if trace_code.is_some() && (login_redirect || has_login_form) {
            return (
                ServiceOutcome::LoginRequired,
                "Claude requires login; only edge region was observed",
                None,
            );
        }
        if trace_code.is_some() {
            return (
                ServiceOutcome::RegionOnly,
                "Only Claude edge region was observed without functional confirmation",
                None,
            );
        }
        if login_redirect || has_login_form {
            return (
                ServiceOutcome::LoginRequired,
                "Claude returned a login page without availability confirmation",
                None,
            );
        }
        return (
            ServiceOutcome::RegionOnly,
            "Claude page returned HTTP 200 without confirmed functional availability",
            None,
        );
    }
    (
        ServiceOutcome::ErrorNetwork,
        "Claude probe returned an unexpected status",
        None,
    )
}
