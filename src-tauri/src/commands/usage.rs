use crate::ServicesExt;
use meridian_core::db::sea::ops::usage::{UsageFilter as CoreUsageFilter, cache_misses, gaps, report};

pub use meridian_core::ipc::usage::{
    UsageBucketListResponse, UsageCacheMissInfoResponse, UsageCacheMissRequest, UsageGapListRequest,
    UsageGapListResponse, UsageReportRequest,
};

/// What was spent, grouped by one thing.
///
/// One command with a dimension rather than one per breakdown: the five
/// groupings and the two time series produce the same shape and differ only in
/// the key, and splitting them would make "the parts add up to the whole" a
/// coincidence between seven functions instead of a property of one.
///
/// `UsageDimension::Total` is how a caller asks for the headline figures. It is
/// the same query with a constant key, which is what stops a summary and the
/// breakdown beneath it from being computed two different ways.
#[tauri::command]
pub async fn get_usage_report(
    app: tauri::AppHandle,
    request: UsageReportRequest,
) -> Result<UsageBucketListResponse, String> {
    let services = app.services();
    let (dimension, filter) = request.into_core();
    services
        .db
        .read(async |tx| report(tx, dimension, &filter).await)
        .await
        .map(|buckets| buckets.into_iter().map(Into::into).collect())
        .map_err(|e| e.to_string())
}

/// Prompt tokens that were in the previous request but billed again instead of
/// read from cache.
#[tauri::command]
pub async fn get_usage_cache_misses(
    app: tauri::AppHandle,
    request: UsageCacheMissRequest,
) -> Result<UsageCacheMissInfoResponse, String> {
    let services = app.services();
    let filter = CoreUsageFilter {
        since_ms: request.since_ms,
        until_ms: request.until_ms,
        origin: request.origin.map(Into::into),
        conversation_id: request.conversation_id,
    };
    services
        .db
        .read(async |tx| cache_misses(tx, &filter).await)
        .await
        .map(|totals| UsageCacheMissInfoResponse {
            missed_tokens: totals.missed_tokens,
            missed_cost: totals.missed_cost,
            miss_count: totals.miss_count,
            measured_messages: totals.measured_messages,
            has_unpriced_misses: totals.has_unpriced_misses,
        })
        .map_err(|e| e.to_string())
}

/// How many gaps one answer lists. The count is always whole; a page this
/// long is already more than anyone reads row by row.
const GAP_LIST_LIMIT: usize = 200;

/// The replies behind the usage page's two warnings, so that "3 replies are
/// incomplete" can be followed to the three.
#[tauri::command]
pub async fn list_usage_gaps(
    app: tauri::AppHandle,
    request: UsageGapListRequest,
) -> Result<UsageGapListResponse, String> {
    let services = app.services();
    let filter = request.into_core();
    services
        .db
        .read(async |tx| gaps(tx, &filter, GAP_LIST_LIMIT).await)
        .await
        .map(|found| UsageGapListResponse {
            total: found.total,
            items: found.items.into_iter().map(Into::into).collect(),
        })
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use meridian_core::db::sea::ops::usage::{UsageBucket, UsageDimension as CoreUsageDimension};
    use meridian_core::ipc::usage::UsageBucketInfoResponse;
    use meridian_core::turn::TurnOrigin as CoreTurnOrigin;

    #[test]
    fn usage_response_maps_every_field_and_serializes_money_as_strings() {
        let bucket = UsageBucket {
            key: "provider".into(),
            label: Some("Provider".into()),
            messages: 1,
            metered_messages: 1,
            subscription_messages: 2,
            external_messages: 3,
            missing_token_usage_messages: 4,
            incomplete_token_usage_messages: 5,
            missing_input_messages: 16,
            missing_output_messages: 17,
            input_tokens: 6,
            output_tokens: 7,
            cache_read_tokens: 8,
            cache_write_tokens: 9,
            reported_input_tokens: 18,
            reported_input_cache_read_tokens: 19,
            cache_reported_input_tokens: 20,
            cache_reported_input_cache_read_tokens: 21,
            cache_reported_input_messages: 22,
            input_cost: "0.1".parse().unwrap(),
            output_cost: "0.2".parse().unwrap(),
            cache_cost: "0.3".parse().unwrap(),
            tool_cost: "0.4".parse().unwrap(),
            total_cost: "1".parse().unwrap(),
            unpriced_token_messages: 10,
            unpriced_tool_messages: 11,
            estimated_token_messages: 12,
            estimated_tool_messages: 13,
            estimated_messages: 14,
            unpriced_messages: 15,
        };

        let value = serde_json::to_value(UsageBucketInfoResponse::from(bucket)).unwrap();
        assert_eq!(value["total_cost"], "1");
        assert_eq!(value["tool_cost"], "0.4");
        assert_eq!(value["unpriced_messages"], 15);
        assert_eq!(value.as_object().unwrap().len(), 29);
        assert_eq!(value["missing_input_messages"], 16);
        assert_eq!(value["reported_input_tokens"], 18);
        assert_eq!(value["reported_input_cache_read_tokens"], 19);
        assert_eq!(value["cache_reported_input_tokens"], 20);
        assert_eq!(value["cache_reported_input_cache_read_tokens"], 21);
        assert_eq!(value["cache_reported_input_messages"], 22);
    }

    #[test]
    fn usage_report_request_is_strict_and_maps_closed_enums() {
        let request: UsageReportRequest = serde_json::from_value(serde_json::json!({
            "dimension": "kind",
            "since_ms": 10,
            "until_ms": null,
            "origin": "sub_agent",
            "conversation_id": "conversation-1",
        }))
        .unwrap();
        let (dimension, filter) = request.into_core();
        assert_eq!(dimension, CoreUsageDimension::Kind);
        assert_eq!(filter.since_ms, Some(10));
        assert_eq!(filter.until_ms, None);
        assert_eq!(filter.origin, Some(CoreTurnOrigin::SubAgent));
        assert_eq!(filter.conversation_id.as_deref(), Some("conversation-1"));

        for invalid in [
            serde_json::json!({
                "dimension": "future",
                "since_ms": null,
                "until_ms": null,
                "origin": null,
                "conversation_id": null,
            }),
            serde_json::json!({
                "dimension": "total",
                "since_ms": null,
                "until_ms": null,
                "origin": null,
                "conversation_id": null,
                "legacy_filter": true,
            }),
            serde_json::json!({
                "dimension": "total",
                "until_ms": null,
                "origin": null,
                "conversation_id": null,
            }),
        ] {
            assert!(serde_json::from_value::<UsageReportRequest>(invalid).is_err());
        }
    }
}
