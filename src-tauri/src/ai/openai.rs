use reqwest::header::{HeaderValue, AUTHORIZATION};
use reqwest::{RequestBuilder, Response};
use serde_json::{json, Value};
use std::time::Duration;

use super::claude::{
    build_key_client, error_identifier, read_capped, ApiError, Capabilities, CatalogModel,
    MessageReply, MessageUsage, ReplyOutcome, StreamedReply, MESSAGE_TIMEOUT,
};
use super::key_store::ApiKey;
use super::stream::{SseParser, StreamUpdate, ToolUse};

const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MAX_ERROR_BYTES: usize = 64 * 1024;
const MODELS_TIMEOUT: Duration = Duration::from_secs(30);

/// Also recognizes older pins, so removing a model never changes its provider.
pub(super) fn is_model_id(id: &str) -> bool {
    id.starts_with("gpt-")
        || id
            .strip_prefix('o')
            .is_some_and(|rest| rest.as_bytes().first().is_some_and(u8::is_ascii_digit))
}

fn supported_model(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("gpt-") else {
        return false;
    };
    let version = rest.split('-').next().unwrap_or_default();
    let supported_version = version == "4.1"
        || version == "4o"
        || version
            .split('.')
            .next()
            .is_some_and(|major| major.parse::<u32>().is_ok_and(|major| major >= 5));
    let suffix = rest.strip_prefix(version).unwrap_or_default();
    supported_version
        && suffix
            .split('-')
            .filter(|part| !part.is_empty())
            .all(|part| {
                matches!(part, "mini" | "nano" | "astra" | "sol" | "terra" | "luna")
                    || part.bytes().all(|byte| byte.is_ascii_digit())
            })
        && id != "gpt-4o-2024-05-13"
}

fn catalog_models(document: &Value) -> Result<Vec<CatalogModel>, ApiError> {
    let rows = document
        .get("data")
        .and_then(Value::as_array)
        .ok_or(ApiError::Malformed)?;
    let mut models = Vec::new();
    for row in rows {
        let id = row
            .get("id")
            .and_then(Value::as_str)
            .ok_or(ApiError::Malformed)?;
        if !supported_model(id) || models.iter().any(|model: &CatalogModel| model.id == id) {
            continue;
        }
        models.push(CatalogModel {
            id: id.to_string(),
            display_name: id.replacen("gpt-", "GPT-", 1),
            created_at: format!(
                "{:020}",
                row.get("created").and_then(Value::as_u64).unwrap_or(0)
            ),
            lifecycle: "active".to_string(),
            // Keep aliases and snapshots so an existing pin remains usable.
            line: None,
            capabilities: Some(Capabilities {
                structured_outputs: true,
                effort_low: id.starts_with("gpt-5") || id.starts_with("gpt-6"),
            }),
        });
    }
    models.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then(left.id.cmp(&right.id))
    });
    Ok(models)
}

fn preferred_model<'a>(models: &'a [CatalogModel], aliases: &[&str]) -> Option<&'a CatalogModel> {
    aliases.iter().find_map(|alias| {
        let available = || {
            models
                .iter()
                .filter(|model| model.lifecycle == "active" && model.is_listed())
        };
        available().find(|model| model.id == *alias).or_else(|| {
            available()
                .filter(|model| {
                    let Some(date) = model.id.strip_prefix(&format!("{alias}-")) else {
                        return false;
                    };
                    let parts: Vec<_> = date.split('-').collect();
                    parts.len() == 3
                        && parts[0].len() == 4
                        && parts[1].len() == 2
                        && parts[2].len() == 2
                        && parts
                            .iter()
                            .all(|part| part.bytes().all(|byte| byte.is_ascii_digit()))
                })
                .max_by(|left, right| left.id.cmp(&right.id))
        })
    })
}

/// One model for each cost tier. The full catalog still resolves existing pins,
/// including caches written before the picker was curated.
pub(super) fn picker_models(models: &[CatalogModel]) -> [Option<&CatalogModel>; 4] {
    let mut picked = [
        preferred_model(
            models,
            &[
                "gpt-6-luna",
                "gpt-5.6-luna",
                "gpt-5.4-mini",
                "gpt-5-mini",
                "gpt-4.1-mini",
                "gpt-4o-mini",
                "gpt-5.4-nano",
                "gpt-5-nano",
            ],
        ),
        preferred_model(
            models,
            &[
                "gpt-6.2-sol",
                "gpt-6.1-sol",
                "gpt-6-sol",
                "gpt-5.6-sol",
                "gpt-5.5",
                "gpt-5.4",
                "gpt-5.2",
                "gpt-5.1",
                "gpt-5",
                "gpt-4.1",
                "gpt-4o",
            ],
        ),
        preferred_model(models, &["gpt-6.2-astra", "gpt-6-astra"]),
        preferred_model(models, &["gpt-6.1-terra"]),
    ];
    if picked.iter().all(Option::is_none) {
        picked[0] = models.iter().find(|model| {
            model.lifecycle == "active" && model.is_listed() && supported_model(&model.id)
        });
    }
    picked
}

pub(super) fn default_model(models: &[CatalogModel]) -> Option<&CatalogModel> {
    picker_models(models).into_iter().flatten().next()
}

fn authorized(request: RequestBuilder, key: &ApiKey) -> Result<RequestBuilder, ApiError> {
    let mut header = HeaderValue::from_str(&format!("Bearer {}", key.expose()))
        .map_err(|_| ApiError::InvalidKey)?;
    header.set_sensitive(true);
    Ok(request.header(AUTHORIZATION, header))
}

fn network_error(error: reqwest::Error) -> ApiError {
    ApiError::Network {
        timed_out: error.is_timeout(),
    }
}

fn generation_error(error: ApiError) -> ApiError {
    match error {
        ApiError::Network { timed_out: true } => ApiError::MessageTimedOut,
        other => other,
    }
}

async fn status_error(mut response: Response) -> ApiError {
    let status = response.status().as_u16();
    let error_type = read_capped(&mut response, MAX_ERROR_BYTES)
        .await
        .ok()
        .and_then(|body| serde_json::from_slice::<Value>(&body).ok())
        .and_then(|body| {
            body.pointer("/error/type")
                .and_then(Value::as_str)
                .and_then(error_identifier)
        });
    ApiError::Status { status, error_type }
}

pub(super) async fn fetch_models(
    base_url: &str,
    key: &ApiKey,
) -> Result<Vec<CatalogModel>, ApiError> {
    let client = build_key_client(!cfg!(test))?;
    let url = format!("{}/v1/models", base_url.trim_end_matches('/'));
    let mut response = authorized(client.get(url).timeout(MODELS_TIMEOUT), key)?
        .send()
        .await
        .map_err(network_error)?;
    if !response.status().is_success() {
        return Err(status_error(response).await);
    }
    let bytes = read_capped(&mut response, MAX_RESPONSE_BYTES).await?;
    let document = serde_json::from_slice(&bytes).map_err(|_| ApiError::Malformed)?;
    catalog_models(&document)
}

fn text_content(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        return text.to_string();
    }
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| block.get("text").and_then(Value::as_str))
        .collect()
}

/// Prompts and schemas stay shared with every provider's existing workflows.
pub(super) fn request_body(body: Value) -> Value {
    let input: Vec<Value> = body.get("messages").and_then(Value::as_array)
        .into_iter().flatten()
        .map(|message| json!({ "role": message["role"], "content": text_content(&message["content"]) }))
        .collect();
    let mut translated = json!({
        "model": body["model"],
        "store": false,
        "instructions": text_content(&body["system"]),
        "input": input,
        "max_output_tokens": body["max_tokens"],
    });
    if body.get("stream").and_then(Value::as_bool) == Some(true) {
        translated["stream"] = json!(true);
    }
    if let Some(schema) = body.pointer("/output_config/format/schema") {
        translated["text"] = json!({ "format": {
            "type": "json_schema", "name": "result", "schema": schema, "strict": true,
        }});
    }
    if body
        .pointer("/output_config/effort")
        .and_then(Value::as_str)
        == Some("low")
    {
        translated["reasoning"] = json!({ "effort": "low" });
    }
    if let Some(tools) = body.get("tools").and_then(Value::as_array) {
        translated["tools"] = Value::Array(tools.iter().map(|tool| json!({
            "type": "function", "name": tool["name"], "description": tool["description"],
            "parameters": tool["input_schema"], "strict": true,
        })).collect());
        translated["tool_choice"] = json!("auto");
        translated["parallel_tool_calls"] = json!(false);
    }
    translated
}

fn usage(body: &Value) -> MessageUsage {
    let count = |path: &str| body.pointer(path).and_then(Value::as_u64).unwrap_or(0);
    let cached = count("/usage/input_tokens_details/cached_tokens");
    MessageUsage {
        input_tokens: count("/usage/input_tokens").saturating_sub(cached),
        output_tokens: count("/usage/output_tokens"),
        cache_read_tokens: cached,
        service_tier: body
            .get("service_tier")
            .and_then(Value::as_str)
            .map(str::to_string),
        ..MessageUsage::default()
    }
}

fn output_text(body: &Value) -> String {
    body.get("output")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| item.get("content").and_then(Value::as_array))
        .flatten()
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("output_text"))
        .filter_map(|part| part.get("text").and_then(Value::as_str))
        .collect()
}

fn refused(body: &Value) -> bool {
    body.pointer("/incomplete_details/reason")
        .and_then(Value::as_str)
        == Some("content_filter")
        || body
            .get("output")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|item| item.get("content").and_then(Value::as_array))
            .flatten()
            .any(|part| part.get("type").and_then(Value::as_str) == Some("refusal"))
}

fn outcome(body: &Value) -> ReplyOutcome<()> {
    if refused(body) {
        return ReplyOutcome::Refused;
    }
    match body.get("status").and_then(Value::as_str) {
        Some("completed") => ReplyOutcome::Parsed(()),
        Some("incomplete")
            if body
                .pointer("/incomplete_details/reason")
                .and_then(Value::as_str)
                == Some("max_output_tokens") =>
        {
            ReplyOutcome::Truncated
        }
        Some("failed") => ReplyOutcome::Unreadable(ApiError::StreamFailed {
            error_type: body
                .pointer("/error/code")
                .and_then(Value::as_str)
                .and_then(error_identifier),
        }),
        _ => ReplyOutcome::Invalid,
    }
}

fn parse_reply<T>(body: &Value, model_id: &str, parse: fn(&Value) -> Option<T>) -> MessageReply<T> {
    let reply = MessageReply {
        model: body
            .get("model")
            .and_then(Value::as_str)
            .filter(|model| !model.is_empty())
            .unwrap_or(model_id)
            .to_string(),
        usage: usage(body),
        stop_category: body
            .pointer("/incomplete_details/reason")
            .and_then(Value::as_str)
            .map(str::to_string),
        outcome: outcome(body),
    };
    super::claude::streamed_document(reply, &output_text(body), parse)
}

pub(super) async fn send_message<T>(
    base_url: &str,
    key: &ApiKey,
    model_id: &str,
    body: &Value,
    parse: fn(&Value) -> Option<T>,
) -> Result<MessageReply<T>, ApiError> {
    let client = build_key_client(!cfg!(test))?;
    let url = format!("{}/v1/responses", base_url.trim_end_matches('/'));
    let mut response = authorized(client.post(url).timeout(MESSAGE_TIMEOUT), key)?
        .json(&request_body(body.clone()))
        .send()
        .await
        .map_err(|error| generation_error(network_error(error)))?;
    if !response.status().is_success() {
        return Err(status_error(response).await);
    }
    let read = match read_capped(&mut response, MAX_RESPONSE_BYTES).await {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes).map_err(|_| ApiError::Malformed),
        Err(error) => Err(generation_error(error)),
    };
    Ok(match read {
        Ok(body) => parse_reply(&body, model_id, parse),
        Err(error) => MessageReply {
            model: model_id.to_string(),
            usage: MessageUsage::default(),
            stop_category: None,
            outcome: ReplyOutcome::Unreadable(error),
        },
    })
}

#[derive(Default)]
struct ResponseStream {
    model: Option<String>,
    text: String,
    usage: MessageUsage,
    final_response: Option<Value>,
    tool_id: Option<String>,
    tool_name: Option<String>,
    tool_arguments: String,
    tool_stopped: bool,
    refused: bool,
}

impl ResponseStream {
    fn apply(
        &mut self,
        event: &Value,
        on_update: &(dyn Fn(StreamUpdate<'_>) + Sync),
    ) -> Result<(), ApiError> {
        match event.get("type").and_then(Value::as_str) {
            Some("response.created" | "response.in_progress") => {
                if let Some(model) = event.pointer("/response/model").and_then(Value::as_str) {
                    self.model = Some(model.to_string());
                }
            }
            Some("response.output_text.delta") => {
                let delta = event
                    .get("delta")
                    .and_then(Value::as_str)
                    .ok_or(ApiError::Malformed)?;
                self.text.push_str(delta);
                on_update(StreamUpdate::Text(delta));
            }
            Some("response.refusal.delta" | "response.refusal.done") => self.refused = true,
            Some("response.output_item.added") => {
                let item = &event["item"];
                match item.get("type").and_then(Value::as_str) {
                    Some("reasoning") => on_update(StreamUpdate::Thinking(0)),
                    Some("function_call") => {
                        if self.tool_id.is_some() {
                            return Err(ApiError::Malformed);
                        }
                        let id = item
                            .get("id")
                            .and_then(Value::as_str)
                            .ok_or(ApiError::Malformed)?;
                        let name = item
                            .get("name")
                            .and_then(Value::as_str)
                            .ok_or(ApiError::Malformed)?;
                        self.tool_id = Some(id.to_string());
                        self.tool_name = Some(name.to_string());
                        on_update(StreamUpdate::ToolUseStarted(name));
                    }
                    _ => {}
                }
            }
            Some("response.function_call_arguments.delta") => {
                self.check_tool(event.get("item_id"))?;
                self.tool_arguments.push_str(
                    event
                        .get("delta")
                        .and_then(Value::as_str)
                        .ok_or(ApiError::Malformed)?,
                );
            }
            Some("response.function_call_arguments.done") => {
                self.check_tool(event.get("item_id"))?;
                self.tool_arguments = event
                    .get("arguments")
                    .and_then(Value::as_str)
                    .ok_or(ApiError::Malformed)?
                    .to_string();
            }
            Some("response.output_item.done")
                if event.pointer("/item/type").and_then(Value::as_str) == Some("function_call") =>
            {
                self.check_tool(event.pointer("/item/id"))?;
                self.tool_arguments = event
                    .pointer("/item/arguments")
                    .and_then(Value::as_str)
                    .ok_or(ApiError::Malformed)?
                    .to_string();
                self.tool_stopped =
                    event.pointer("/item/status").and_then(Value::as_str) == Some("completed");
            }
            Some("response.completed" | "response.incomplete" | "response.failed") => {
                let response = event
                    .get("response")
                    .filter(|body| body.is_object())
                    .ok_or(ApiError::Malformed)?;
                self.model = response
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| self.model.take());
                self.usage = usage(response);
                on_update(StreamUpdate::Usage {
                    usage: &self.usage,
                    last: true,
                });
                self.final_response = Some(response.clone());
            }
            Some("error") => {
                return Err(ApiError::StreamFailed {
                    error_type: event
                        .get("code")
                        .and_then(Value::as_str)
                        .and_then(error_identifier),
                })
            }
            _ => {}
        }
        Ok(())
    }

    fn check_tool(&self, id: Option<&Value>) -> Result<(), ApiError> {
        if self.tool_id.as_deref().is_some()
            && self.tool_id.as_deref() == id.and_then(Value::as_str)
        {
            Ok(())
        } else {
            Err(ApiError::Malformed)
        }
    }

    fn finish(self, model_id: &str, error: Option<ApiError>) -> StreamedReply {
        let mut outcome = match error {
            Some(error) => ReplyOutcome::Unreadable(generation_error(error)),
            None => self
                .final_response
                .as_ref()
                .map_or(ReplyOutcome::Invalid, outcome),
        };
        if self.refused {
            outcome = ReplyOutcome::Refused;
        }
        let stop_category = self
            .final_response
            .as_ref()
            .and_then(|body| body.pointer("/incomplete_details/reason"))
            .and_then(Value::as_str)
            .map(str::to_string);
        StreamedReply {
            reply: MessageReply {
                model: self.model.unwrap_or_else(|| model_id.to_string()),
                usage: self.usage,
                stop_category,
                outcome,
            },
            text: self.text,
            tool_use: self.tool_name.map(|name| {
                ToolUse::from_response(
                    name,
                    serde_json::from_str(&self.tool_arguments).ok(),
                    self.tool_stopped,
                )
            }),
        }
    }
}

async fn read_stream(
    response: &mut Response,
    stream: &mut ResponseStream,
    on_update: &(dyn Fn(StreamUpdate<'_>) + Sync),
) -> Result<(), ApiError> {
    let mut parser = SseParser::default();
    let mut events = Vec::new();
    let mut received = 0;
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        received += chunk.len();
        if received > MAX_RESPONSE_BYTES {
            return Err(ApiError::Malformed);
        }
        parser.push(&chunk, &mut events)?;
        for event in events.drain(..) {
            let document = serde_json::from_str(&event.data).map_err(|_| ApiError::Malformed)?;
            stream.apply(&document, on_update)?;
            if stream.final_response.is_some() {
                return Ok(());
            }
        }
    }
    Err(ApiError::Malformed)
}

pub(super) async fn stream_message(
    base_url: &str,
    key: &ApiKey,
    model_id: &str,
    body: &Value,
    on_update: &(dyn Fn(StreamUpdate<'_>) + Sync),
) -> Result<StreamedReply, ApiError> {
    let client = build_key_client(!cfg!(test))?;
    let url = format!("{}/v1/responses", base_url.trim_end_matches('/'));
    let mut response = authorized(client.post(url).timeout(MESSAGE_TIMEOUT), key)?
        .json(&request_body(body.clone()))
        .send()
        .await
        .map_err(|error| generation_error(network_error(error)))?;
    if !response.status().is_success() {
        return Err(status_error(response).await);
    }
    let mut stream = ResponseStream::default();
    let error = read_stream(&mut response, &mut stream, on_update)
        .await
        .err();
    Ok(stream.finish(model_id, error))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogs_include_text_models_and_keep_provider_routing_for_old_pins() {
        let models = catalog_models(&json!({"data": [
            {"id":"gpt-5.4-mini", "created": 20}, {"id":"gpt-5.4-mini-2026-03-17", "created": 20},
            {"id":"gpt-4.1", "created": 10}, {"id":"gpt-4o-2024-05-13"},
            {"id":"gpt-5.4-pro"}, {"id":"gpt-4o-audio-preview"}, {"id":"text-embedding-3-large"},
            {"id":"gpt-5.4-mini", "created": 20}
        ]}))
        .unwrap();
        assert_eq!(models.len(), 3);
        assert_eq!(default_model(&models).unwrap().id, "gpt-5.4-mini");
        assert!(is_model_id("gpt-4o-2024-05-13"));
        assert!(is_model_id("o3-mini"));
        assert!(!is_model_id("claude-sonnet-4-5"));
    }

    #[test]
    fn picker_shows_four_current_tiers_from_an_existing_cache() {
        let models = catalog_models(&json!({"data": [
            {"id":"gpt-6.2-astra"}, {"id":"gpt-6.2-sol"}, {"id":"gpt-6-luna"},
            {"id":"gpt-6-astra"}, {"id":"gpt-6.1-sol"}, {"id":"gpt-6.1-terra"},
            {"id":"gpt-5.4-mini"}, {"id":"gpt-5.4-mini-2026-03-17"},
            {"id":"gpt-5.5"}, {"id":"gpt-5.5-2026-04-23"}, {"id":"gpt-4o"}
        ]}))
        .unwrap();
        assert!(models.iter().all(|model| model.line.is_none()));
        let ids = picker_models(&models).map(|model| model.map(|model| model.id.as_str()));
        assert_eq!(
            ids,
            [
                Some("gpt-6-luna"),
                Some("gpt-6.2-sol"),
                Some("gpt-6.2-astra"),
                Some("gpt-6.1-terra"),
            ]
        );
        assert_eq!(default_model(&models).unwrap().id, "gpt-6-luna");
        assert!(models
            .iter()
            .any(|model| model.id == "gpt-5.5-2026-04-23" && model.is_listed()));
    }

    #[test]
    fn picker_prefers_aliases_and_falls_back_within_each_tier() {
        let models = catalog_models(&json!({"data": [
            {"id":"gpt-5.4-mini-2026-03-17", "created": 100}, {"id":"gpt-5.4-mini", "created": 1},
            {"id":"gpt-5.5-2026-04-23"}, {"id":"gpt-5.4"}, {"id":"gpt-6-astra"}
        ]}))
        .unwrap();
        let ids = picker_models(&models).map(|model| model.map(|model| model.id.as_str()));
        assert_eq!(
            ids,
            [
                Some("gpt-5.4-mini"),
                Some("gpt-5.5-2026-04-23"),
                Some("gpt-6-astra"),
                None,
            ]
        );

        let legacy = catalog_models(&json!({"data": [{"id":"gpt-4o"}]})).unwrap();
        assert_eq!(default_model(&legacy).unwrap().id, "gpt-4o");
        assert_eq!(picker_models(&legacy).into_iter().flatten().count(), 1);
    }

    #[test]
    fn requests_preserve_context_and_translate_schemas_and_tools() {
        let translated = request_body(json!({
            "model":"gpt-5.4-mini", "max_tokens":8000, "stream":true,
            "system":[{"type":"text","text":"Instructions", "cache_control":{"type":"ephemeral"}}],
            "messages":[{"role":"user","content":[{"type":"text","text":"Context"}]}, {"role":"assistant","content":"Answer"}, {"role":"user","content":"Question"}],
            "tools":super::super::prompt::follow_up_tools()
        }));
        assert_eq!(translated["instructions"], "Instructions");
        assert_eq!(translated["input"][0]["content"], "Context");
        assert_eq!(translated["input"][1]["role"], "assistant");
        assert_eq!(translated["store"], false);
        assert_eq!(translated["tools"][0]["type"], "function");
        assert_eq!(translated["parallel_tool_calls"], false);
        assert!(translated.to_string().find("cache_control").is_none());
        let schema = request_body(
            json!({"model":"gpt-5.4-mini","max_tokens":16000,"messages":[],"system":[],"output_config":{"effort":"low","format":{"schema":super::super::prompt::output_schema()}}}),
        );
        assert_eq!(schema["text"]["format"]["strict"], true);
        assert_eq!(schema["reasoning"]["effort"], "low");
    }

    #[test]
    fn completed_reply_counts_cached_input_once_and_checks_refusals_and_truncation() {
        let mut body = json!({"model":"gpt-5.4-mini", "status":"completed", "usage":{"input_tokens":100,"input_tokens_details":{"cached_tokens":30},"output_tokens":20}, "output":[{"type":"message","content":[{"type":"output_text","text":"{\"statements\":[\"assertEquals(1, solve());\"]}"}]}]});
        let reply = parse_reply(&body, "requested", super::super::claude::parse_statements);
        assert_eq!(reply.usage.input_tokens, 70);
        assert_eq!(reply.usage.cache_read_tokens, 30);
        assert!(matches!(reply.outcome, ReplyOutcome::Parsed(_)));
        body["status"] = json!("incomplete");
        body["incomplete_details"] = json!({"reason":"max_output_tokens"});
        assert_eq!(outcome(&body), ReplyOutcome::Truncated);
        body["incomplete_details"] = json!({"reason":"content_filter"});
        assert_eq!(outcome(&body), ReplyOutcome::Refused);
        body["status"] = json!("completed");
        body["incomplete_details"] = Value::Null;
        body["output"][0]["content"] = json!([{"type":"refusal","refusal":"Refused"}]);
        assert_eq!(outcome(&body), ReplyOutcome::Refused);
    }

    #[test]
    fn streamed_function_call_requires_finished_item_and_preserves_partial_proposals() {
        let mut stream = ResponseStream::default();
        let events = [
            json!({"type":"response.output_text.delta","delta":"Updated."}),
            json!({"type":"response.output_item.added","item":{"id":"fc_1","type":"function_call","name":"propose_code_change"}}),
            json!({"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"{\"summary\":\"Fix\",\"code\":\"class Test {}\"}"}),
            json!({"type":"response.function_call_arguments.done","item_id":"fc_1","arguments":"{\"summary\":\"Fix\",\"code\":\"class Test {}\"}"}),
        ];
        for event in events {
            stream.apply(&event, &|_| {}).unwrap();
        }
        assert!(!stream.tool_stopped);
        stream.apply(&json!({"type":"response.output_item.done","item":{"id":"fc_1","type":"function_call","status":"completed","arguments":"{\"summary\":\"Fix\",\"code\":\"class Test {}\"}"}}), &|_| {}).unwrap();
        stream.apply(&json!({"type":"response.completed","response":{"status":"completed","model":"gpt-5.4-mini","usage":{"input_tokens":5,"output_tokens":10}}}), &|_| {}).unwrap();
        let reply = stream.finish("requested", None);
        assert_eq!(reply.text, "Updated.");
        assert_eq!(reply.reply.outcome, ReplyOutcome::Parsed(()));
        let tool = reply.tool_use.unwrap();
        assert!(tool.stopped);
        assert_eq!(tool.input.unwrap()["summary"], "Fix");
    }

    #[test]
    fn interrupted_stream_retains_usage_and_error_identifiers_are_sanitized() {
        let mut stream = ResponseStream::default();
        stream.apply(&json!({"type":"response.output_item.added","item":{"id":"fc_1","type":"function_call","name":"propose_code_change"}}), &|_| {}).unwrap();
        let reply = stream.finish("gpt-5.4-mini", Some(ApiError::Malformed));
        assert!(matches!(
            reply.reply.outcome,
            ReplyOutcome::Unreadable(ApiError::Malformed)
        ));
        assert!(!reply.tool_use.unwrap().stopped);
        let mut stream = ResponseStream::default();
        let error = stream
            .apply(
                &json!({"type":"error","code":"sk-do-not-echo","message":"secret"}),
                &|_| {},
            )
            .unwrap_err();
        assert_eq!(error, ApiError::StreamFailed { error_type: None });
    }
}
