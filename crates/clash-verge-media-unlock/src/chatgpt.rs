use std::time::Instant;

use reqwest::{Client, StatusCode, header::HeaderMap};

use crate::types::{
    CheckDetails, ServiceCategory, ServiceCheckGoal, ServiceExitFamily, ServiceExitProof, ServiceOutcome, TargetMeta,
    UnlockItem,
};
use crate::utils::{
    classify_common_status, elapsed_ms, fetch_bounded, get_trace_location_checked, is_geo_blocked_text,
};

pub(crate) const CHATGPT_ID: &str = "builtin:chatgpt";
pub(crate) const CHATGPT_NAME: &str = "ChatGPT";
const BLOCKED_CODES: &[&str] = &["AF", "BY", "CN", "CU", "HK", "IR", "KP", "MO", "RU", "SY", "VE"];

pub(crate) const CHATGPT_META: TargetMeta<'static> = TargetMeta {
    id: CHATGPT_ID,
    name: CHATGPT_NAME,
    category: ServiceCategory::Ai,
    goal: ServiceCheckGoal::FeatureAvailability,
    scope: "OpenAI compliance API + edge region",
};

struct ComplianceResult {
    status: StatusCode,
    headers: HeaderMap,
    body: String,
}

pub(super) async fn check_chatgpt(client: &Client) -> UnlockItem {
    let started = Instant::now();
    let mut trace_error: Option<ServiceOutcome> = None;

    let trace = match get_trace_location_checked(client, "https://chatgpt.com/cdn-cgi/trace").await {
        Ok((obs, _)) => Some(obs),
        Err((err_outcome, _, _)) => {
            trace_error = Some(err_outcome);
            match get_trace_location_checked(client, "https://chat.openai.com/cdn-cgi/trace").await {
                Ok((obs, _)) => Some(obs),
                Err((fallback_err, _, _)) => {
                    if fallback_err == ServiceOutcome::ErrorTls {
                        trace_error = Some(ServiceOutcome::ErrorTls);
                    }
                    None
                }
            }
        }
    };
    let trace_code = trace.as_ref().and_then(|obs| obs.loc.clone());
    let region = trace_code.as_deref().map(UnlockItem::region_label);

    let compliance = match fetch_bounded(client, "https://api.openai.com/compliance/cookie_requirements").await {
        Ok(fetched) => Ok(ComplianceResult {
            status: fetched.status,
            headers: fetched.headers,
            body: fetched.body,
        }),
        Err((outcome, detail)) => Err((outcome, detail)),
    };

    let (outcome, detail, http_status, retry_after, trace_only_decision) = match compliance {
        Ok(resp) => {
            let (out, msg, retry) =
                classify_chatgpt(Some((resp.status, &resp.headers, &resp.body)), trace_code.as_deref());
            // api.openai.com is a distinct host without an echoed exit IP, so never promote exit proof here.
            (out, msg, Some(resp.status.as_u16()), retry, false)
        }
        Err((err_outcome, _err_detail)) => {
            if err_outcome == ServiceOutcome::ErrorTls {
                return UnlockItem::finish(
                    CHATGPT_META,
                    ServiceOutcome::ErrorTls,
                    CheckDetails {
                        region,
                        latency_ms: Some(elapsed_ms(started)),
                        evidence_detail: Some("TLS verification failed on OpenAI compliance endpoint".to_string()),
                        ..Default::default()
                    },
                );
            }
            if trace_code.is_none() && trace_error == Some(ServiceOutcome::ErrorTls) {
                return UnlockItem::finish(
                    CHATGPT_META,
                    ServiceOutcome::ErrorTls,
                    CheckDetails {
                        latency_ms: Some(elapsed_ms(started)),
                        evidence_detail: Some("TLS verification failed on ChatGPT edge trace".to_string()),
                        ..Default::default()
                    },
                );
            }
            let (out, msg, retry) = classify_chatgpt(None, trace_code.as_deref());
            let final_outcome = if trace_code.is_none() { err_outcome } else { out };
            let decided_by_trace = trace_code.is_some()
                && matches!(final_outcome, ServiceOutcome::Restricted | ServiceOutcome::RegionOnly);
            (final_outcome, msg, None, retry, decided_by_trace)
        }
    };

    let (exit_proof, exit_family, observed_exit_ip) = if trace_only_decision
        && let Some(obs) = trace
        && let Some(ip) = obs.ip
    {
        (ServiceExitProof::TargetEchoedIp, obs.family, Some(ip))
    } else {
        (ServiceExitProof::Unconfirmed, ServiceExitFamily::Unknown, None)
    };

    UnlockItem::finish(
        CHATGPT_META,
        outcome,
        CheckDetails {
            region,
            latency_ms: Some(elapsed_ms(started)),
            evidence_detail: Some(detail.to_string()),
            retry_after_secs: retry_after,
            http_status,
            status_override: None,
            exit_proof,
            exit_family,
            observed_exit_ip,
        },
    )
}

pub(crate) fn classify_chatgpt(
    compliance: Option<(StatusCode, &HeaderMap, &str)>,
    trace_code: Option<&str>,
) -> (ServiceOutcome, &'static str, Option<u32>) {
    let is_blocked_region = trace_code.is_some_and(|code| BLOCKED_CODES.contains(&code));

    if let Some((status, headers, body)) = compliance {
        let lower = body.to_ascii_lowercase();
        if let Some(common) = classify_common_status(status, headers, &lower) {
            return common;
        }
        if is_geo_blocked_text(&lower) {
            return (
                ServiceOutcome::Restricted,
                "OpenAI compliance endpoint reported unsupported region",
                None,
            );
        }
        if is_blocked_region {
            return (
                ServiceOutcome::Restricted,
                "ChatGPT edge region is in the unsupported list",
                None,
            );
        }
        if status.is_success() && serde_json::from_str::<serde_json::Value>(body).is_ok_and(|v| v.is_object()) {
            return (
                ServiceOutcome::Available,
                "OpenAI compliance API returned valid JSON for a supported region",
                None,
            );
        }
        if trace_code.is_some() {
            return (
                ServiceOutcome::RegionOnly,
                "Compliance API did not return valid confirmation; only edge region was observed",
                None,
            );
        }
        return (
            ServiceOutcome::ErrorNetwork,
            "OpenAI compliance API returned an unexpected response",
            None,
        );
    }

    // Per §4: compliance failure with only a trace country code MUST NEVER report Available.
    if trace_code.is_some() {
        if is_blocked_region {
            (
                ServiceOutcome::Restricted,
                "Compliance API unreachable; edge region is in the unsupported list",
                None,
            )
        } else {
            (
                ServiceOutcome::RegionOnly,
                "Compliance API failed; only edge region was observed (not sufficient for Available)",
                None,
            )
        }
    } else {
        (
            ServiceOutcome::ErrorNetwork,
            "Both ChatGPT edge trace and compliance API failed",
            None,
        )
    }
}
