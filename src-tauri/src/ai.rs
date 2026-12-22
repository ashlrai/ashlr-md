//! AI provider bridge — Tauri commands that proxy LLM requests via reqwest.
//!
//! All HTTP calls live here (not in the webview) to avoid CORS restrictions
//! and to keep API keys out of the browser context.
//!
//! Supported providers:
//!   - "ollama"     — local Ollama server at http://localhost:11434
//!   - "anthropic"  — Anthropic Messages API (SSE streaming)
//!   - "local-inference" — the `localInference` server from
//!     `~/.ashlr/config.json` (OpenAI-compatible, loopback only by default,
//!     never sent a key; see `local_inference.rs`)
//!
//! `OLLAMA_HOST` and `ANTHROPIC_BASE_URL` override those hosts (see
//! `base_urls.rs`), so a LiteLLM gateway or Phantom proxy can sit in front.
//!
//! Event protocol (JS listens on these channels):
//!   "ai://delta"  { requestId: String, delta: String }   — token chunk
//!   "ai://done"   { requestId: String }                  — stream complete
//!   "ai://error"  { requestId: String, error: String }   — hard error

use crate::redact;
use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::base_urls;
use crate::local_inference;

// ---------------------------------------------------------------------------
// Shared message type (mirrors TypeScript AIMessage)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Msg {
    pub role: String,
    pub content: String,
}

// ---------------------------------------------------------------------------
// Tauri event payload structs
// ---------------------------------------------------------------------------

#[derive(Clone, Serialize)]
struct DeltaPayload {
    #[serde(rename = "requestId")]
    request_id: String,
    delta: String,
}

#[derive(Clone, Serialize)]
struct DonePayload {
    #[serde(rename = "requestId")]
    request_id: String,
}

#[derive(Clone, Serialize)]
struct ErrorPayload {
    #[serde(rename = "requestId")]
    request_id: String,
    error: String,
}

// ---------------------------------------------------------------------------
// Ollama response types (NDJSON streaming)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct OllamaTagsResponse {
    models: Vec<OllamaModel>,
}

#[derive(Deserialize)]
struct OllamaModel {
    name: String,
}

#[derive(Deserialize)]
struct OllamaChatChunk {
    message: Option<OllamaChatMessage>,
    done: Option<bool>,
}

#[derive(Deserialize)]
struct OllamaChatMessage {
    content: String,
}

// ---------------------------------------------------------------------------
// Anthropic response types (SSE)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct AnthropicContentDelta {
    #[serde(rename = "type")]
    kind: String,
    text: Option<String>,
}

#[derive(Deserialize)]
struct AnthropicStreamEvent {
    #[serde(rename = "type")]
    kind: String,
    delta: Option<AnthropicContentDelta>,
}

// ---------------------------------------------------------------------------
// Ollama preferred model order
// ---------------------------------------------------------------------------

const OLLAMA_PREFERRED: &[&str] = &["llama3.2", "llama3.1", "qwen2.5", "mistral", "phi3"];

/// The detect-ollama transport error. The bare "Ollama not reachable" said
/// nothing to do next; this keeps that prefix (the frontend matches it) and
/// names the fix.
const OLLAMA_UNREACHABLE: &str = "Ollama not reachable; start it with `ollama serve`, \
    or point OLLAMA_HOST at a running Ollama.";

/// The transport error when a chat request cannot be sent to Ollama: the
/// server stopped or OLLAMA_HOST is wrong. "Ollama request failed: error
/// sending request" named no next step; this keeps the prefix the frontend
/// matches and names the fix.
fn ollama_request_error(cause: impl std::fmt::Display) -> String {
    format!(
        "Ollama request failed: {cause}. Check that Ollama is running (`ollama serve`) \
         and that OLLAMA_HOST points at it."
    )
}

/// The transport error when a request cannot be sent to Anthropic: a network
/// or proxy problem. "Anthropic request failed: error sending request" named
/// no next step; this keeps the prefix the frontend matches and names the
/// next step.
fn anthropic_request_error(cause: impl std::fmt::Display) -> String {
    format!(
        "Anthropic request failed: {cause}. Check your network connection and any \
         proxy or VPN, then send the message again."
    )
}

/// A mid-answer connection drop on a streamed reply. "Stream read error:
/// error decoding response body" did not say the words already streamed are
/// kept and the fix is to send again.
fn stream_read_error(cause: impl std::fmt::Display) -> String {
    format!(
        "Stream read error: {cause}. The connection dropped mid-answer; send the \
         message again."
    )
}

/// The error when the Anthropic HTTP client cannot be built (a proxy or TLS
/// misconfiguration): the bare "Anthropic client setup failed" pointed at
/// nothing to check.
fn anthropic_setup_error(cause: impl std::fmt::Display) -> String {
    format!(
        "Anthropic client setup failed: {cause}. Check ANTHROPIC_BASE_URL and any \
         proxy settings, then send the message again."
    )
}

/// The `data:` payload of an Anthropic SSE `error` event turned into a
/// sentence: the raw JSON dump ("Anthropic stream error:
/// {"type":"error","error":{"type":"overloaded_error",...}}") named no cause
/// and no fix, and whatever fields the API adds reach the user only through
/// the known `type`/`message` pair here.
fn anthropic_stream_error(data: &str) -> String {
    #[derive(Deserialize)]
    struct StreamErrorBody {
        #[serde(rename = "type")]
        kind: Option<String>,
        message: Option<String>,
    }
    #[derive(Deserialize)]
    struct StreamError {
        error: Option<StreamErrorBody>,
    }
    let parsed = serde_json::from_str::<StreamError>(data)
        .ok()
        .and_then(|v| v.error);
    let (kind, message) = match parsed {
        Some(e) => (e.kind.unwrap_or_default(), e.message.unwrap_or_default()),
        None => (String::new(), String::new()),
    };
    let why = if !kind.is_empty() && !message.is_empty() {
        format!("{kind}: {message}")
    } else if !kind.is_empty() {
        kind.clone()
    } else if !message.is_empty() {
        message
    } else {
        data.chars().take(200).collect()
    };
    // Retryable conditions say to send again; the rest (auth, invalid
    // request) point at Settings.
    let fix = match kind.as_str() {
        "overloaded_error" | "rate_limit_error" | "api_error" => {
            " Wait a moment, then send the message again."
        }
        "authentication_error" | "permission_error" | "not_found_error" => {
            " Check the Anthropic API key and model in Settings."
        }
        _ => " Send the message again; if it keeps failing, check Settings.",
    };
    format!("Anthropic stream error: {why}.{fix}")
}

/// Probe Ollama (localhost:11434 unless `OLLAMA_HOST` is set).  Returns the
/// best available model name
/// (by OLLAMA_PREFERRED order, then first installed), or None.
#[tauri::command]
pub async fn ai_detect_ollama() -> Result<Option<String>, String> {
    detect_ollama_at(&local_inference::ollama_base_url()?).await
}

/// Error when Ollama's `/api/tags` returns non-JSON or an unexpected shape.
fn ollama_tags_decode_error(cause: impl std::fmt::Display) -> String {
    format!(
        "Ollama returned an unexpected /api/tags response ({cause}). Check OLLAMA_HOST and that Ollama is up to date (`ollama --version`), then retry."
    )
}

/// [`ai_detect_ollama`] against an explicit Ollama base URL.
async fn detect_ollama_at(base: &str) -> Result<Option<String>, String> {
    let client = local_inference::local_client_builder_gated(local_inference::offline(), base)?
        .timeout(std::time::Duration::from_secs(4))
        .build()
        .map_err(|e| {
            format!("Ollama HTTP client setup failed: {e}. Check proxy/TLS environment variables or restart Ashlr MD.")
        })?;

    let resp = client
        .get(format!("{base}/api/tags"))
        .send()
        .await
        .map_err(|_| OLLAMA_UNREACHABLE.to_string())?;

    if !resp.status().is_success() {
        return Ok(None);
    }

    let body: OllamaTagsResponse = resp
        .json()
        .await
        .map_err(|e| ollama_tags_decode_error(e.without_url()))?;
    if body.models.is_empty() {
        return Ok(None);
    }

    // Pick by preference order first (strip ":latest" suffix for comparison).
    for preferred in OLLAMA_PREFERRED {
        if let Some(full) = body.models.iter().find(|m| {
            let base = m.name.split(':').next().unwrap_or(&m.name);
            base.starts_with(preferred)
        }) {
            return Ok(Some(full.name.clone()));
        }
    }

    // Fall back to first available.
    Ok(Some(body.models[0].name.clone()))
}

// ---------------------------------------------------------------------------
// Main generation command
// ---------------------------------------------------------------------------

/// Stream a chat completion.  Results are delivered via Tauri events rather
/// than the return value so the frontend can start rendering immediately.
///
/// The command returns Ok(()) as soon as the stream task is spawned — the
/// actual data arrives via "ai://delta" / "ai://done" / "ai://error" events.
#[tauri::command]
pub async fn ai_generate(
    app: AppHandle,
    provider: String,
    model: String,
    api_key: Option<String>,
    messages: Vec<Msg>,
    request_id: String,
) -> Result<(), String> {
    // Spawn onto the async runtime so the command returns immediately.
    tauri::async_runtime::spawn(async move {
        let result = match provider.as_str() {
            "ollama" => stream_ollama(app.clone(), model, messages, request_id.clone()).await,
            "local-inference" => {
                stream_local_inference(app.clone(), messages, request_id.clone()).await
            }
            "anthropic" => match anthropic_key(api_key) {
                Ok(key) => {
                    stream_anthropic(app.clone(), model, key, messages, request_id.clone()).await
                }
                Err(e) => Err(e),
            },
            other => Err(format!("Unknown provider: {other}. Pick Ollama, a local model or Anthropic in the AI sidebar.")),
        };

        if let Err(e) = result {
            let _ = app.emit(
                "ai://error",
                ErrorPayload {
                    request_id,
                    error: e,
                },
            );
        }
    });

    Ok(())
}

/// POST a chat request to Ollama at `base` and return the response once it
/// has a success status. An error never carries `base`'s credentials.
async fn send_ollama_chat(
    client: &Client,
    base: &str,
    body: &impl Serialize,
) -> Result<reqwest::Response, String> {
    send_ollama_chat_gated(local_inference::offline(), client, base, body).await
}

/// [`send_ollama_chat`] with the offline flag explicit. A non-loopback host
/// is refused before the request when offline.
async fn send_ollama_chat_gated(
    offline: bool,
    client: &Client,
    base: &str,
    body: &impl Serialize,
) -> Result<reqwest::Response, String> {
    local_inference::ensure_offline_loopback(offline, base)?;
    let resp = client
        .post(format!("{base}/api/chat"))
        .json(body)
        .send()
        .await
        .map_err(|e| ollama_request_error(e.without_url()))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let body = redact::error_body(&text, &redact::url_secrets(base));
        return Err(ollama_http_error(status, &body));
    }
    Ok(resp)
}

/// The next step for a failed `/api/chat` status. The raw body alone
/// ("Ollama error 404: {"error":"model \"x\" not found"}") named nothing to
/// do; each status now appends the fix. The `Ollama error {status}:` prefix
/// stays so the frontend's error mapper still recognises it.
fn ollama_http_error(status: reqwest::StatusCode, body: &str) -> String {
    let fix = match status.as_u16() {
        404 => match ollama_missing_model(body) {
            Some(model) => format!(
                "the model is not pulled; run `ollama pull {model}`, then send again"
            ),
            None => "check that OLLAMA_HOST points at your Ollama (the reply did not name a model)".to_string(),
        },
        400 => "the request was refused (often a prompt over the model's context limit); select less text, then send again".to_string(),
        401 | 403 => "Ollama refused the request; check that OLLAMA_HOST points at your Ollama".to_string(),
        500..=599 => "Ollama failed to run the model; run `ollama run` on it to see why, or restart it with `ollama serve`".to_string(),
        _ => "check that Ollama is running (`ollama serve`) and OLLAMA_HOST points at it, then send again".to_string(),
    };
    format!("Ollama error {status}: {body}. {fix}")
}

/// The model Ollama named as missing in `{"error":"model \"NAME\" not
/// found"}` (the inner quotes arrive backslash-escaped). Only a plausible
/// model name is echoed into the fix; anything else falls back to the
/// generic message above.
fn ollama_missing_model(body: &str) -> Option<String> {
    // `model \"` is 8 bytes: the word, a space, a backslash, the open quote.
    let start = body.find("model \\\"")? + 8;
    let end = body[start..].find("\\\"")? + start;
    let name = &body[start..end];
    if !name.is_empty()
        && name.len() <= 128
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '-'))
    {
        Some(name.to_string())
    } else {
        None
    }
}

/// POST a messages request to Anthropic at `base` with `api_key` and return
/// the response once it has a success status. An error never carries the key.
async fn send_anthropic(
    client: &Client,
    base: &str,
    api_key: &str,
    body: &impl Serialize,
) -> Result<reqwest::Response, String> {
    send_anthropic_unless_offline(local_inference::offline(), client, base, api_key, body).await
}

/// [`send_anthropic`] with the offline flag explicit: in offline mode the
/// Anthropic path is unreachable, refused before any connection is made
/// (even to a loopback gateway).
async fn send_anthropic_unless_offline(
    offline: bool,
    client: &Client,
    base: &str,
    api_key: &str,
    body: &impl Serialize,
) -> Result<reqwest::Response, String> {
    if offline {
        return Err(local_inference::OFFLINE_REFUSAL.to_string());
    }
    let resp = client
        .post(format!("{base}/v1/messages"))
        .header("x-api-key", api_key)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .header("content-type", "application/json")
        .json(body)
        .send()
        .await
        .map_err(|e| anthropic_request_error(e.without_url()))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let mut secrets = redact::url_secrets(base);
        secrets.push(api_key.to_string());
        let body = redact::error_body(&text, &secrets);
        return Err(anthropic_http_error(status, &body));
    }
    Ok(resp)
}

/// The next step for a failed `/v1/messages` status. The raw body alone
/// ("Anthropic error 401: {...}") named nothing to do; each status now
/// appends the fix. The `Anthropic error {status}:` prefix stays so the
/// frontend's error mapper still recognises it.
fn anthropic_http_error(status: reqwest::StatusCode, body: &str) -> String {
    let fix = match status.as_u16() {
        401 | 403 => "the API key was rejected; replace it in Settings > AI > Anthropic".to_string(),
        404 => "the model name was not found; check the model configured for Anthropic in Settings > AI".to_string(),
        429 => "the key is rate limited; wait a moment, then send again".to_string(),
        529 => "Anthropic is overloaded; wait a moment, then send again".to_string(),
        500..=599 => "Anthropic had a server error; wait a moment, then send again".to_string(),
        _ => "send the message again; if it keeps failing, check the Anthropic settings in Settings > AI".to_string(),
    };
    format!("Anthropic error {status}: {body}. {fix}")
}

/// Remove the first complete line from a streamed response's bytes and
/// return it decoded and trimmed, or `None` until a newline has arrived.
///
/// The bytes are decoded a whole line at a time: a network chunk can end in
/// the middle of a multi-byte character (an em dash, a curly quote, CJK or an
/// emoji), and decoding each chunk on its own turned both halves into U+FFFD,
/// so the answer (and any text it replaced in the document) showed `�`. A
/// `\n` byte never occurs inside a multi-byte UTF-8 character.
fn take_line(buf: &mut Vec<u8>) -> Option<String> {
    let nl = buf.iter().position(|&b| b == b'\n')?;
    let rest = buf.split_off(nl + 1);
    let line = std::mem::replace(buf, rest);
    Some(String::from_utf8_lossy(&line).trim().to_string())
}

// ---------------------------------------------------------------------------
// Ollama streaming
// ---------------------------------------------------------------------------

async fn stream_ollama(
    app: AppHandle,
    model: String,
    messages: Vec<Msg>,
    request_id: String,
) -> Result<(), String> {
    let base = local_inference::ollama_base_url()?;
    let client = local_inference::local_client_for(&base)?;

    #[derive(Serialize)]
    struct OllamaChatRequest {
        model: String,
        messages: Vec<Msg>,
        stream: bool,
    }

    let body = OllamaChatRequest {
        model,
        messages,
        stream: true,
    };

    let resp = send_ollama_chat(&client, &base, &body).await?;

    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| stream_read_error(e.without_url()))?;
        buf.extend_from_slice(&chunk);

        // NDJSON — process complete lines.
        while let Some(line) = take_line(&mut buf) {
            if line.is_empty() {
                continue;
            }
            if let Ok(chunk_obj) = serde_json::from_str::<OllamaChatChunk>(&line) {
                if let Some(msg) = chunk_obj.message {
                    if !msg.content.is_empty() {
                        let _ = app.emit(
                            "ai://delta",
                            DeltaPayload {
                                request_id: request_id.clone(),
                                delta: msg.content,
                            },
                        );
                    }
                }
                if chunk_obj.done == Some(true) {
                    let _ = app.emit(
                        "ai://done",
                        DonePayload {
                            request_id: request_id.clone(),
                        },
                    );
                    return Ok(());
                }
            }
        }
    }

    // Stream ended without an explicit done marker — emit done anyway.
    let _ = app.emit("ai://done", DonePayload { request_id });
    Ok(())
}

// ---------------------------------------------------------------------------
// localInference (OpenAI-compatible SSE, no key)
// ---------------------------------------------------------------------------

/// Said when `~/.ashlr/config.json` has no `localInference` block. The
/// "localInference is not configured" prefix stays for the frontend's error
/// mapper; the sentence after names the command that writes the block.
const LOCAL_INFERENCE_UNCONFIGURED: &str =
    "localInference is not configured in ~/.ashlr/config.json. \
     Run `mdopener-mcp setup --local` to add it, or pick another provider in the AI sidebar.";

/// Stream from the `localInference` server. The config is re-read and
/// re-validated here, so an invalid or remote-without-opt-in block never
/// sends a request. The model comes from the config (default qwen3.8:27b),
/// and no key header of any kind is attached.
async fn stream_local_inference(
    app: AppHandle,
    messages: Vec<Msg>,
    request_id: String,
) -> Result<(), String> {
    let cfg = local_inference::load()?.ok_or_else(|| LOCAL_INFERENCE_UNCONFIGURED.to_string())?;
    let client = local_inference::local_client_for(&cfg.base_url)?;
    let body = serde_json::json!({ "model": cfg.model, "messages": messages, "stream": true });
    let resp = local_inference::send_chat(&client, &cfg.base_url, &body).await?;

    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| stream_read_error(e.without_url()))?;
        buf.extend_from_slice(&chunk);
        while let Some(line) = take_line(&mut buf) {
            match local_inference::parse_sse_line(&line) {
                local_inference::SseLine::Delta(delta) => {
                    let _ = app.emit(
                        "ai://delta",
                        DeltaPayload {
                            request_id: request_id.clone(),
                            delta,
                        },
                    );
                }
                local_inference::SseLine::Done => {
                    let _ = app.emit("ai://done", DonePayload { request_id });
                    return Ok(());
                }
                local_inference::SseLine::Skip => {}
            }
        }
    }
    let _ = app.emit("ai://done", DonePayload { request_id });
    Ok(())
}

// ---------------------------------------------------------------------------
// Anthropic SSE streaming
// ---------------------------------------------------------------------------

/// Default model constant — easy to update when Anthropic releases new versions.
// The Anthropic model is chosen on the frontend and passed in per request.
/// API version header required by Anthropic.
/// The key for an Anthropic request: the Settings key the frontend passed,
/// unless `ASHLR_MD_ANTHROPIC_KEY_FROM_ENV=1`, in which case only
/// `ANTHROPIC_API_KEY` is used (see [`base_urls::anthropic_env_key_from`]).
/// The environment value stays in this process: it is never sent to the
/// frontend, written to Settings or the keychain, logged, or put in an error.
fn anthropic_key(settings_key: Option<String>) -> Result<String, String> {
    match base_urls::anthropic_env_key() {
        None => Ok(settings_key.unwrap_or_default()),
        Some(Ok(k)) => Ok(k.value),
        Some(Err(why)) => Err(why.to_string()),
    }
}

/// Value-free status of the environment-key opt-in, for the sidebar and
/// Settings. Never carries the key.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnthropicEnvKeyStatus {
    /// `ASHLR_MD_ANTHROPIC_KEY_FROM_ENV=1`: the Settings key is not used.
    enabled: bool,
    /// The environment key passes the rules.
    usable: bool,
    /// The key is a `phm_` placeholder.
    placeholder: bool,
    /// Why it cannot be used, when it cannot.
    problem: Option<String>,
}

#[tauri::command]
pub fn anthropic_env_key_status() -> AnthropicEnvKeyStatus {
    match base_urls::anthropic_env_key() {
        None => AnthropicEnvKeyStatus {
            enabled: false,
            usable: false,
            placeholder: false,
            problem: None,
        },
        Some(Ok(k)) => AnthropicEnvKeyStatus {
            enabled: true,
            usable: true,
            placeholder: k.kind == base_urls::EnvKeyKind::Placeholder,
            problem: None,
        },
        Some(Err(why)) => AnthropicEnvKeyStatus {
            enabled: true,
            usable: false,
            placeholder: false,
            problem: Some(why.to_string()),
        },
    }
}

const ANTHROPIC_VERSION: &str = "2023-06-01";
/// Max tokens for responses.
const ANTHROPIC_MAX_TOKENS: u32 = 4096;

async fn stream_anthropic(
    app: AppHandle,
    model: String,
    api_key: String,
    messages: Vec<Msg>,
    request_id: String,
) -> Result<(), String> {
    // Validate the endpoint before anything else: a refused ANTHROPIC_BASE_URL
    // returns here, before a client exists, so the key is never sent.
    if local_inference::offline() {
        return Err(local_inference::OFFLINE_REFUSAL.to_string());
    }
    let base = base_urls::anthropic_base_url_checked().map_err(|e| e.to_string())?;
    // No redirects: the key goes only to the validated host, never to a
    // redirect target (x-api-key is not stripped on cross-host redirects).
    let client = local_inference::anthropic_client_builder(&base)?
        .build()
        .map_err(anthropic_setup_error)?;

    // Separate system messages from user/assistant turns (Anthropic API requirement).
    let system_content: String = messages
        .iter()
        .filter(|m| m.role == "system")
        .map(|m| m.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");

    let chat_messages: Vec<&Msg> = messages.iter().filter(|m| m.role != "system").collect();

    #[derive(Serialize)]
    struct AnthropicRequest<'a> {
        model: String,
        max_tokens: u32,
        system: String,
        messages: Vec<&'a Msg>,
        stream: bool,
    }

    let body = AnthropicRequest {
        model,
        max_tokens: ANTHROPIC_MAX_TOKENS,
        system: system_content,
        messages: chat_messages,
        stream: true,
    };

    let resp = send_anthropic(&client, &base, &api_key, &body).await?;

    // Anthropic streams SSE.  Lines look like:
    //   data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hello"}}
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| stream_read_error(e.without_url()))?;
        buf.extend_from_slice(&chunk);

        // Process complete SSE lines.
        while let Some(line) = take_line(&mut buf) {
            if let Some(data) = line.strip_prefix("data: ") {
                if data == "[DONE]" {
                    let _ = app.emit(
                        "ai://done",
                        DonePayload {
                            request_id: request_id.clone(),
                        },
                    );
                    return Ok(());
                }
                if let Ok(event) = serde_json::from_str::<AnthropicStreamEvent>(data) {
                    match event.kind.as_str() {
                        "content_block_delta" => {
                            if let Some(delta) = event.delta {
                                if delta.kind == "text_delta" {
                                    if let Some(text) = delta.text {
                                        if !text.is_empty() {
                                            let _ = app.emit(
                                                "ai://delta",
                                                DeltaPayload {
                                                    request_id: request_id.clone(),
                                                    delta: text,
                                                },
                                            );
                                        }
                                    }
                                }
                            }
                        }
                        "message_stop" => {
                            let _ = app.emit(
                                "ai://done",
                                DonePayload {
                                    request_id: request_id.clone(),
                                },
                            );
                            return Ok(());
                        }
                        "error" => {
                            return Err(anthropic_stream_error(data));
                        }
                        _ => {} // ping, message_start, content_block_start, etc.
                    }
                }
            }
        }
    }

    // Stream ended — emit done.
    let _ = app.emit("ai://done", DonePayload { request_id });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        anthropic_http_error, anthropic_request_error, anthropic_stream_error, ollama_http_error,
        ollama_missing_model, ollama_request_error, stream_read_error, take_line,
        LOCAL_INFERENCE_UNCONFIGURED, OLLAMA_UNREACHABLE,
    };

    /// Transport failures used to stop at the bare reqwest text ("error
    /// sending request") with no next step; each now names the cause and the
    /// command or setting that fixes it, keeping the prefixes the frontend
    /// matches on.
    #[test]
    fn transport_errors_keep_their_prefixes_and_name_the_fix() {
        assert!(OLLAMA_UNREACHABLE.starts_with("Ollama not reachable"));
        assert!(OLLAMA_UNREACHABLE.contains("`ollama serve`"));
        assert!(OLLAMA_UNREACHABLE.contains("OLLAMA_HOST"));
        let m = ollama_request_error("error sending request");
        assert!(
            m.starts_with("Ollama request failed: error sending request"),
            "{m}"
        );
        assert!(
            m.contains("`ollama serve`") && m.contains("OLLAMA_HOST"),
            "{m}"
        );
        let a = anthropic_request_error("error sending request");
        assert!(
            a.starts_with("Anthropic request failed: error sending request"),
            "{a}"
        );
        assert!(a.contains("send the message again"), "{a}");
        let setup = super::anthropic_setup_error("invalid proxy config");
        assert!(
            setup.starts_with("Anthropic client setup failed: invalid proxy config"),
            "{setup}"
        );
        assert!(setup.contains("ANTHROPIC_BASE_URL"), "{setup}");
        let s = stream_read_error("error decoding response body");
        assert!(
            s.starts_with("Stream read error: error decoding response body"),
            "{s}"
        );
        assert!(s.contains("dropped mid-answer"), "{s}");
        assert!(s.contains("send the message again"), "{s}");
    }

    /// A provider's HTTP status used to reach the user as the raw body
    /// alone ("Ollama error 404: {"error":"model \"x\" not found"}"):
    /// each status now appends the fix, and a missing model names the pull
    /// command, while the "Provider error NNN:" prefix the frontend matches
    /// on is unchanged.
    #[test]
    fn http_status_errors_keep_their_prefix_and_name_the_fix() {
        let missing = ollama_http_error(
            reqwest::StatusCode::NOT_FOUND,
            r#"{"error":"model \"llama3.2\" not found"}"#,
        );
        assert!(missing.starts_with("Ollama error 404"), "{missing}");
        assert!(missing.contains("ollama pull llama3.2"), "{missing}");

        let no_model = ollama_http_error(reqwest::StatusCode::NOT_FOUND, r#"{"error":"weird"}"#);
        assert!(no_model.contains("OLLAMA_HOST"), "{no_model}");

        let refused = ollama_http_error(reqwest::StatusCode::BAD_REQUEST, "{}");
        assert!(refused.contains("select less text"), "{refused}");

        let auth = anthropic_http_error(reqwest::StatusCode::UNAUTHORIZED, "{}");
        assert!(auth.starts_with("Anthropic error 401"), "{auth}");
        assert!(
            auth.contains("API key") && auth.contains("Settings"),
            "{auth}"
        );

        let limited = anthropic_http_error(reqwest::StatusCode::TOO_MANY_REQUESTS, "{}");
        assert!(limited.contains("rate limited"), "{limited}");

        let busy = anthropic_http_error(reqwest::StatusCode::from_u16(529).unwrap(), "{}");
        assert!(busy.contains("overloaded"), "{busy}");
    }

    /// Only a plausible model name is echoed into the `ollama pull` fix: a
    /// body without the marker, or a name with markup, gets the generic fix.
    #[test]
    fn a_missing_ollama_model_is_named_only_when_plausible() {
        assert_eq!(
            ollama_missing_model(r#"{"error":"model \"qwen3:8b\" not found"}"#).as_deref(),
            Some("qwen3:8b")
        );
        assert_eq!(
            ollama_missing_model(r#"{"error":"no model detected"}"#),
            None
        );
        assert_eq!(ollama_missing_model(r#"model \"<b>x</b>\""#), None);
        assert_eq!(ollama_missing_model("model \\\""), None);
    }

    /// An unconfigured `localInference` block used to stop at the file it
    /// lives in; the message now names the setup command, keeping the
    /// prefix the frontend matches on.
    #[test]
    fn an_unconfigured_local_inference_names_the_setup_command() {
        assert!(LOCAL_INFERENCE_UNCONFIGURED.starts_with("localInference is not configured"));
        assert!(LOCAL_INFERENCE_UNCONFIGURED.contains("mdopener-mcp setup --local"));
        assert!(LOCAL_INFERENCE_UNCONFIGURED.contains("another provider"));
    }

    /// An SSE `error` event used to reach the user as raw JSON
    /// ("Anthropic stream error: {"type":"error",...}"): it is now the
    /// error's own type and message plus a next step, and fields the API did
    /// not define never reach the message.
    #[test]
    fn a_stream_error_names_the_cause_and_the_fix_not_the_json() {
        let overloaded = anthropic_stream_error(
            r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#,
        );
        assert_eq!(
            overloaded,
            "Anthropic stream error: overloaded_error: Overloaded. Wait a moment, then \
             send the message again."
        );
        let auth = anthropic_stream_error(
            r#"{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key","extra":"skipped"}}"#,
        );
        assert!(
            auth.contains("authentication_error: invalid x-api-key"),
            "{auth}"
        );
        assert!(auth.contains("Settings"), "{auth}");
        assert!(!auth.contains("skipped"), "{auth}");
        assert!(!auth.contains('{'), "{auth}");
        // An event that is not the expected JSON is bounded, not dropped.
        let odd = anthropic_stream_error("not json at all");
        assert!(
            odd.starts_with("Anthropic stream error: not json at all"),
            "{odd}"
        );
        assert!(odd.contains("Send the message again"), "{odd}");
    }

    /// A chunk boundary inside a character used to turn it into two U+FFFD.
    #[test]
    fn a_character_split_across_chunks_is_decoded_whole() {
        let event = "data: {\"text\":\"caf\u{e9} \u{2014} \u{1f600}\"}\n";
        let bytes = event.as_bytes();
        for cut in 1..bytes.len() {
            let mut buf = Vec::new();
            buf.extend_from_slice(&bytes[..cut]);
            let mut lines = Vec::new();
            while let Some(l) = take_line(&mut buf) {
                lines.push(l);
            }
            buf.extend_from_slice(&bytes[cut..]);
            while let Some(l) = take_line(&mut buf) {
                lines.push(l);
            }
            assert_eq!(lines, vec![event.trim().to_string()], "cut at {cut}");
            assert!(buf.is_empty());
        }
    }

    #[test]
    fn lines_wait_for_their_newline() {
        let mut buf = b"a\r\n\nb".to_vec();
        assert_eq!(take_line(&mut buf).as_deref(), Some("a"));
        assert_eq!(take_line(&mut buf).as_deref(), Some(""));
        assert_eq!(take_line(&mut buf), None);
        assert_eq!(buf, b"b");
    }
}

/// No key, proxy token or URL credential reaches an error string (and so the
/// `ai://error` event the UI shows), whatever the endpoint answers.
#[cfg(test)]
mod redaction_tests {
    use super::{detect_ollama_at, send_anthropic, send_ollama_chat};
    use crate::test_stub::{closed, leaked_windows, serve, Mode};

    const KEY: &str = "sk-ant-CANARYq7X2w9Z4k3M8vB";
    const PROXY_TOKEN: &str = "ptokCANARYh8J3k6L1z4X7cVb";
    const OLLAMA_USER: &str = "ollauser";
    const OLLAMA_PASS: &str = "pwCANARYn1M5q9W3e7R2tYu";

    fn body() -> serde_json::Value {
        serde_json::json!({ "model": "m", "messages": [] })
    }

    fn roots() -> Vec<(&'static str, String)> {
        vec![
            ("401 echoing the request", serve(Mode::Echo401)),
            ("302 redirect", serve(Mode::Redirect)),
            ("closed port", closed()),
        ]
    }

    fn secrets() -> Vec<String> {
        vec![
            KEY.to_string(),
            PROXY_TOKEN.to_string(),
            OLLAMA_PASS.to_string(),
            crate::redact::basic_credential(OLLAMA_USER, OLLAMA_PASS),
        ]
    }

    const NAMES: [&str; 4] = ["api key", "proxy token", "URL password", "Basic credential"];

    /// Each leak as "<case>: <secret> (<n> windows)"; empty when clean.
    fn leaks(label: &str, err: &str) -> Vec<String> {
        secrets()
            .iter()
            .zip(NAMES)
            .filter_map(|(s, name)| {
                let n = leaked_windows(err, s).len();
                (n > 0).then(|| format!("{label}: {name} ({n} windows)"))
            })
            .collect()
    }

    #[tokio::test]
    async fn anthropic_errors_never_carry_the_key_or_proxy_token() {
        let client =
            crate::local_inference::anthropic_client_builder_gated(false, "http://127.0.0.1")
                .unwrap()
                .build()
                .unwrap();
        let mut reached = false;
        let mut found = Vec::new();
        for (label, root) in roots() {
            let base = format!("{root}/x/_phantom/{PROXY_TOKEN}");
            let err = send_anthropic(&client, &base, KEY, &body())
                .await
                .expect_err(label);
            if label.starts_with("401") {
                assert!(err.contains("401"), "{label}: did not reach the stub");
                reached = true;
            }
            found.extend(leaks(label, &err));
        }
        assert!(reached);
        assert!(found.is_empty(), "{found:#?}");
    }

    #[tokio::test]
    async fn ollama_errors_never_carry_url_credentials_or_tokens() {
        let client = crate::local_inference::client().unwrap();
        let mut reached = false;
        let mut found = Vec::new();
        for (label, root) in roots() {
            let with_creds =
                root.replace("http://", &format!("http://{OLLAMA_USER}:{OLLAMA_PASS}@"));
            let base = format!("{with_creds}/x/_phantom/{PROXY_TOKEN}");
            let err = send_ollama_chat(&client, &base, &body())
                .await
                .expect_err(label);
            if label.starts_with("401") {
                assert!(err.contains("401"), "{label}: did not reach the stub");
                reached = true;
            }
            found.extend(leaks(label, &err));
        }
        assert!(reached);
        assert!(found.is_empty(), "{found:#?}");
    }

    /// A token written as the URL's user name (`https://TOKEN@host`, no
    /// password) is sent as `Basic base64("TOKEN:")`; a gateway echoing the
    /// request must not give it back in either spelling.
    #[tokio::test]
    async fn a_token_as_the_url_user_name_is_not_echoed_back() {
        const TOKEN: &str = "utokCANARYd4F8g2H6j9K3mNp";
        let client = crate::local_inference::client().unwrap();
        let root = serve(Mode::Echo401);
        let base = root.replace("http://", &format!("http://{TOKEN}@"));
        let err = send_ollama_chat(&client, &base, &body())
            .await
            .expect_err("401");
        assert!(err.contains("401"), "did not reach the stub: {err}");
        let basic = crate::redact::basic_credential(TOKEN, "");
        for (name, secret) in [("user name", TOKEN), ("Basic credential", basic.as_str())] {
            let n = leaked_windows(&err, secret).len();
            assert_eq!(n, 0, "{name}: {n} windows leaked in {err}");
        }
    }

    #[tokio::test]
    async fn ollama_detection_errors_never_carry_url_credentials_or_tokens() {
        let mut found = Vec::new();
        let mut cases = roots();
        cases.push(("200 with a bad body", serve(Mode::EchoBadJson)));
        for (label, root) in cases {
            let with_creds =
                root.replace("http://", &format!("http://{OLLAMA_USER}:{OLLAMA_PASS}@"));
            let base = format!("{with_creds}/x/_phantom/{PROXY_TOKEN}");
            match detect_ollama_at(&base).await {
                Err(err) => found.extend(leaks(label, &err)),
                // A refused or non-2xx probe means "no Ollama", not an error.
                Ok(v) => assert!(
                    v.is_none() && !label.starts_with("200"),
                    "{label}: expected a decode error"
                ),
            }
        }
        assert!(found.is_empty(), "{found:#?}");
    }

    #[tokio::test]
    async fn embedding_errors_never_carry_url_credentials_or_tokens() {
        let client = crate::local_inference::client().unwrap();
        let mut cases = roots();
        cases.push(("200 with a bad body", serve(Mode::EchoBadJson)));
        let mut found = Vec::new();
        for (label, root) in cases {
            let with_creds =
                root.replace("http://", &format!("http://{OLLAMA_USER}:{OLLAMA_PASS}@"));
            let base = format!("{with_creds}/x/_phantom/{PROXY_TOKEN}");
            let err =
                crate::embed::fetch_embeddings_at(&client, &base, "m", &["hello".to_string()])
                    .await
                    .expect_err(label);
            found.extend(leaks(label, &err));
        }
        assert!(found.is_empty(), "{found:#?}");
    }
}

/// LiteLLM compatibility, hermetic: a fake LiteLLM-shaped proxy on 127.0.0.1
/// (port 0, no network) records the raw request. Asserts the configured base
/// URL is honored, the path is LiteLLM's Anthropic route `/v1/messages`, and
/// only the configured key (or a `phm_` placeholder) is sent. The leak check
/// is proven red with an injected canary header.
#[cfg(test)]
mod litellm_compat_tests {
    use super::send_anthropic;
    use crate::base_urls::{anthropic_base_url_checked_from, anthropic_env_key_from};
    use reqwest::Client;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;

    const CANARIES: [&str; 4] = [
        "sk-ant-CANARY-env-anthropic-0001",
        "sk-CANARY-openai-0002",
        "CANARY-gemini-0003",
        "CANARY-claude-oauth-0004",
    ];

    /// One-shot recorder: returns (base URL, receiver of the raw request).
    fn litellm_stub() -> (String, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = s.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf).to_string();
                if let Some(end) = text.find("\r\n\r\n") {
                    let len = text[..end]
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            k.eq_ignore_ascii_case("content-length")
                                .then(|| v.trim().parse::<usize>().ok())?
                        })
                        .unwrap_or(0);
                    if buf.len() >= end + 4 + len {
                        break;
                    }
                }
            }
            let body = r#"{"content":[{"type":"text","text":"ok"}]}"#;
            let _ = write!(
                s,
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = tx.send(String::from_utf8_lossy(&buf).to_string());
        });
        (base, rx)
    }

    /// Err when any secret other than `allowed` appears in the raw request.
    fn only_key(raw: &str, allowed: &str) -> Result<(), String> {
        match CANARIES
            .iter()
            .find(|c| **c != allowed && raw.contains(**c))
        {
            Some(_) => Err("leak: a non-configured key reached the proxy".into()),
            None => Ok(()),
        }
    }

    fn request_line(raw: &str) -> &str {
        raw.lines().next().unwrap_or("")
    }

    fn header<'a>(raw: &'a str, name: &str) -> Option<&'a str> {
        raw.lines().find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.eq_ignore_ascii_case(name).then(|| v.trim())
        })
    }

    fn client() -> Client {
        crate::local_inference::anthropic_client_builder_gated(false, "http://127.0.0.1")
            .unwrap()
            .build()
            .unwrap()
    }

    #[tokio::test]
    async fn leak_check_is_red_for_an_injected_key() {
        let (base, rx) = litellm_stub();
        client()
            .post(format!("{base}/v1/messages"))
            .header("x-api-key", "sk-litellm-configured")
            .header("x-extra", CANARIES[1])
            .body("{}")
            .send()
            .await
            .unwrap();
        let raw = rx.recv().unwrap();
        assert!(only_key(&raw, "sk-litellm-configured").is_err());
    }

    #[tokio::test]
    async fn anthropic_honors_base_url_uses_v1_messages_and_sends_only_the_configured_key() {
        for key in ["sk-litellm-virtual-key", "phm_session_placeholder_abc"] {
            let (stub, rx) = litellm_stub();
            let base =
                anthropic_base_url_checked_from(Some(&stub)).expect("loopback http accepted");
            assert_eq!(
                base.trim_end_matches('/'),
                stub,
                "configured base URL honored"
            );
            send_anthropic(
                &client(),
                &base,
                key,
                &serde_json::json!({"model":"m","messages":[]}),
            )
            .await
            .expect("stub answers 200");
            let raw = rx.recv().unwrap();
            assert!(
                request_line(&raw).starts_with("POST /v1/messages "),
                "{}",
                request_line(&raw)
            );
            assert_eq!(header(&raw, "x-api-key"), Some(key));
            assert_eq!(header(&raw, "authorization"), None);
            only_key(&raw, key).unwrap();
        }
    }

    #[test]
    fn an_environment_anthropic_key_is_not_used_without_the_opt_in() {
        let stub = "http://127.0.0.1:4000";
        assert!(anthropic_env_key_from(None, Some(CANARIES[0]), Some(stub), None).is_none());
        assert!(anthropic_env_key_from(Some("0"), Some(CANARIES[0]), Some(stub), None).is_none());
    }
}

#[cfg(test)]
mod offline_tests {
    use super::{ollama_tags_decode_error, send_anthropic_unless_offline, send_ollama_chat_gated};

    /// Canary: in offline mode the Anthropic builder and the send path never
    /// open a connection, not even to a loopback gateway. A second listener
    /// on a lookalike address (127.0.0.2) stays silent too: there is no
    /// fallback host. `offline == false` still reaches the loopback gateway.
    #[tokio::test]
    async fn anthropic_is_unreachable_offline() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", l.local_addr().unwrap().port());
        let canary = tokio::net::TcpListener::bind("127.0.0.2:0").await.unwrap();
        let canary_base = format!("http://127.0.0.2:{}", canary.local_addr().unwrap().port());
        let err = crate::local_inference::anthropic_client_builder_gated(true, &base).unwrap_err();
        assert_eq!(err, crate::local_inference::OFFLINE_REFUSAL);
        let err =
            crate::local_inference::anthropic_client_builder_gated(true, &canary_base).unwrap_err();
        assert_eq!(err, crate::local_inference::OFFLINE_REFUSAL);

        let client = crate::local_inference::anthropic_client_builder_gated(false, &base)
            .unwrap()
            .build()
            .unwrap();
        let body = serde_json::json!({ "messages": [{ "role": "user", "content": "document-text-canary" }] });
        let err = send_anthropic_unless_offline(true, &client, &base, "sk-ant-canary", &body)
            .await
            .unwrap_err();
        assert_eq!(err, crate::local_inference::OFFLINE_REFUSAL);
        let hit = tokio::time::timeout(std::time::Duration::from_millis(300), l.accept()).await;
        assert!(
            hit.is_err(),
            "offline Anthropic request reached the listener"
        );
        let canary_hit =
            tokio::time::timeout(std::time::Duration::from_millis(200), canary.accept()).await;
        assert!(
            canary_hit.is_err(),
            "offline Anthropic request reached the lookalike"
        );

        // Sanity: the same call online does reach the loopback gateway and
        // still does not touch the lookalike.
        let online = tokio::spawn(async move { l.accept().await.is_ok() });
        let _ = tokio::time::timeout(
            std::time::Duration::from_millis(500),
            send_anthropic_unless_offline(false, &client, &base, "sk-ant-canary", &body),
        )
        .await;
        assert!(
            online.await.unwrap(),
            "online request should reach the listener"
        );
        let canary_hit =
            tokio::time::timeout(std::time::Duration::from_millis(200), canary.accept()).await;
        assert!(
            canary_hit.is_err(),
            "online Anthropic request fell back to the lookalike"
        );
    }

    /// Ollama chat uses the same host gate: a lookalike is not contacted.
    #[tokio::test]
    async fn offline_ollama_chat_never_contacts_lookalike() {
        let l = tokio::net::TcpListener::bind("127.0.0.2:0").await.unwrap();
        let base = format!("http://127.0.0.2:{}", l.local_addr().unwrap().port());
        let client = crate::local_inference::client().unwrap();
        let err = send_ollama_chat_gated(
            true,
            &client,
            &base,
            &serde_json::json!({"model": "m", "messages": []}),
        )
        .await
        .unwrap_err();
        assert!(err.contains("remote-not-allowed"), "{err}");
        assert!(!err.contains("127.0.0.2"), "{err}");
        let hit = tokio::time::timeout(std::time::Duration::from_millis(300), l.accept()).await;
        assert!(hit.is_err(), "offline Ollama chat contacted the lookalike");
    }

    #[test]
    fn ollama_tags_decode_error_names_host_and_version_check() {
        let msg = ollama_tags_decode_error("expected value at line 1 column 1");
        assert!(msg.contains("OLLAMA_HOST"), "{msg}");
        assert!(msg.contains("`ollama --version`"), "{msg}");
    }
}
