//! Apple Foundation Models bridge — spawns and communicates with the
//! `mdopener-afm` Swift sidecar via stdin/stdout JSON-Lines.
//!
//! **Platform availability: macOS only.**
//!
//! The AFM sidecar is a macOS-exclusive binary that requires Apple Silicon
//! and macOS 26+.  On Windows and Linux all public entry-points compile to
//! stubs that return `Ok(None)` / a clear unavailability error, so the
//! provider chain falls through to Ollama or cloud AI without any platform-
//! specific build machinery.
//!
//! The macOS implementation uses a long-lived sidecar process: it is spawned
//! lazily on the first call and kept alive.  Requests are serialised through
//! a Mutex so the sidecar only ever sees one request at a time, matching its
//! simple single-threaded request loop.
//!
//! Event protocol (JS listens on the same channels as ai.rs):
//!   "ai://delta"  { requestId: String, delta: String }
//!   "ai://done"   { requestId: String }
//!   "ai://error"  { requestId: String, error: String }

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

// `Emitter` (app.emit) is only used by the macOS streaming path.
#[cfg(target_os = "macos")]
use tauri::Emitter;

/// A failed read or write on the on-device model's helper process. The bare
/// "Failed to write to sidecar stdin: Broken pipe" said nothing to do next;
/// a broken pipe means the helper exited, so sending again starts a new one.
#[cfg(any(test, target_os = "macos"))]
fn sidecar_io_error(step: &str, cause: impl std::fmt::Display) -> String {
    format!(
        "Could not {step} the on-device model's helper process: {cause}. It likely exited; \
         send the request again, or pick another AI provider in the AI sidebar."
    )
}

/// A line from the helper that is not the JSON it writes. The bare "Failed
/// to parse sidecar response" named neither what the line was nor what to do
/// next; like a pipe failure it is the model process misbehaving, so the
/// next step is the same.
#[cfg(any(test, target_os = "macos"))]
fn sidecar_parse_error(e: impl std::fmt::Display, trimmed: &str) -> String {
    format!(
        "Could not read the on-device model's answer ({e}; line: {trimmed:?}). Send the \
         request again; if it keeps failing, restart Ashlr MD or pick another AI provider."
    )
}

/// The way on when the on-device model cannot answer and retrying will not
/// help: every other provider in the sidebar still works.
#[cfg(any(test, target_os = "macos"))]
const OTHER_PROVIDER: &str = "pick another AI provider in the AI sidebar";

/// The model's state lock is poisoned. The bare "poisoned lock: another task
/// failed inside" named neither the model nor the fix: only a restart clears
/// a poisoned lock.
#[cfg(any(test, target_os = "macos"))]
fn state_lock_error() -> String {
    format!(
        "The on-device model stopped: an earlier request crashed while using it. \
         Restart Ashlr MD, or {OTHER_PROVIDER}."
    )
}

/// The helper binary is not beside the app. This used to tell everyone to
/// run a build script that only exists in a source checkout.
#[cfg(any(test, target_os = "macos"))]
fn helper_missing() -> String {
    format!(
        "The on-device model's helper (mdopener-afm) is missing from this copy of Ashlr MD. \
         Reinstall Ashlr MD (in a source checkout, run \
         `bash src-tauri/bins/mdopener-afm/build.sh`), or {OTHER_PROVIDER}."
    )
}

/// The helper started without the `pipe` ("stdin", "stdout") the app talks
/// to it through; "sidecar has no stdin" said nothing to do next.
#[cfg(any(test, target_os = "macos"))]
fn helper_pipe_missing(pipe: &str) -> String {
    format!(
        "Could not connect to the on-device model's helper process (it started without \
         {pipe}). Restart Ashlr MD, or {OTHER_PROVIDER}."
    )
}

/// The helper said the model is unavailable and gave no reason (it gives one
/// for every case it knows). The usual cause is Apple Intelligence being off.
#[cfg(any(test, target_os = "macos"))]
fn unavailable_without_reason() -> String {
    format!(
        "Apple Foundation Models are unavailable on this Mac. Check that Apple Intelligence \
         is on in System Settings > Apple Intelligence & Siri, then restart Ashlr MD, or \
         {OTHER_PROVIDER}."
    )
}

/// The request could not be written as JSON; the bare serde text named
/// neither what was being sent nor what to do.
#[cfg(any(test, target_os = "macos"))]
fn request_encode_error(e: impl std::fmt::Display) -> String {
    format!(
        "Could not encode the request for the on-device model: {e}. Send the request \
         again, or {OTHER_PROVIDER}."
    )
}

// ---------------------------------------------------------------------------
// Re-use the DeltaPayload / DonePayload / ErrorPayload types from ai.rs.
// They are not pub there, so we redefine the identical shapes here.
// Only the macOS streaming path emits them, so they exist only there.
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
#[derive(Clone, Serialize)]
struct DeltaPayload {
    #[serde(rename = "requestId")]
    request_id: String,
    delta: String,
}

#[cfg(target_os = "macos")]
#[derive(Clone, Serialize)]
struct DonePayload {
    #[serde(rename = "requestId")]
    request_id: String,
}

#[cfg(target_os = "macos")]
#[derive(Clone, Serialize)]
struct ErrorPayload {
    #[serde(rename = "requestId")]
    request_id: String,
    error: String,
}

// ---------------------------------------------------------------------------
// Message wire type (mirrors ai.rs::Msg and TypeScript AIMessage)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AfmMsg {
    pub role: String,
    pub content: String,
}

// ---------------------------------------------------------------------------
// Managed state — one definition used on all platforms so lib.rs can always
// call `app.manage(AfmState::default())` without cfg guards at the call site.
// ---------------------------------------------------------------------------

/// Tauri managed state for the AFM sidecar.
///
/// On non-macOS platforms the inner `Option` is always `None`; the mutex is
/// still present so the type is uniform across platforms.
///
/// The field is read only by the macOS sidecar code. It cannot be cfg-gated
/// without splitting the type (lib.rs manages `AfmState` on every platform),
/// so the unread-field lint is allowed off macOS only.
pub struct AfmState(
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub  std::sync::Mutex<Option<AfmStateInner>>,
);

impl Default for AfmState {
    fn default() -> Self {
        AfmState(std::sync::Mutex::new(None))
    }
}

// ---------------------------------------------------------------------------
// macOS-only internals
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
mod macos {
    //! macOS-only implementation: sidecar types, discovery, initialisation,
    //! and streaming generation.

    use std::io::{BufRead, BufReader, Write};
    use std::path::PathBuf;
    use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

    use serde::{Deserialize, Serialize};
    use tauri::{AppHandle, Emitter, Manager};

    use super::{AfmMsg, AfmState, DeltaPayload, DonePayload};

    // -----------------------------------------------------------------------
    // JSON-Lines types exchanged with the Swift sidecar
    // -----------------------------------------------------------------------

    /// The first line the sidecar writes on startup.
    #[derive(Deserialize)]
    pub(super) struct SidecarInit {
        pub available: bool,
        pub reason: Option<String>,
        pub model: Option<String>,
    }

    /// A request we write to the sidecar's stdin (one JSON line).
    #[derive(Serialize)]
    pub(super) struct SidecarRequest<'a> {
        pub id: &'a str,
        pub messages: &'a [AfmMsg],
        pub stream: bool,
    }

    /// Lines the sidecar writes per request. The init line's fields
    /// ([`SidecarInit`]) are unknown keys here, which serde skips.
    #[derive(Deserialize)]
    pub(super) struct SidecarLine {
        pub id: Option<String>,
        pub delta: Option<String>,
        pub done: Option<bool>,
        pub error: Option<String>,
    }

    // -----------------------------------------------------------------------
    // Live sidecar process handle
    // -----------------------------------------------------------------------

    pub(crate) struct SidecarProcess {
        pub stdin: ChildStdin,
        pub stdout: BufReader<ChildStdout>,
        pub _child: Child, // kept alive; dropped when the app exits
        pub model_name: String,
    }

    // -----------------------------------------------------------------------
    // Inner state variant (macOS only)
    // -----------------------------------------------------------------------

    pub enum AfmStateInner {
        Available(SidecarProcess),
        Unavailable(String), // human-readable reason
    }

    // -----------------------------------------------------------------------
    // Sidecar binary discovery
    // -----------------------------------------------------------------------

    /// Find the `mdopener-afm` binary.
    ///
    /// Search order:
    ///   1. Next to the app bundle resources (production Tauri bundle).
    ///   2. `src-tauri/target/release/mdopener-afm` relative to the binary
    ///      (works for `tauri dev` which puts the Tauri binary in target/debug).
    ///   3. The same directory as the running Tauri binary (fallback).
    pub(super) fn find_sidecar_binary(app: &AppHandle) -> Option<PathBuf> {
        // 1. Tauri resource directory (production bundle).
        if let Ok(res_dir) = app.path().resource_dir() {
            let candidate = res_dir.join("mdopener-afm");
            if candidate.exists() {
                return Some(candidate);
            }
        }

        // 2. Relative to the running binary: go up to target/ root.
        if let Ok(exe) = std::env::current_exe() {
            if let Some(target_dir) = exe.parent().and_then(|p| p.parent()) {
                let candidate = target_dir.join("release").join("mdopener-afm");
                if candidate.exists() {
                    return Some(candidate);
                }
                // Same profile directory (release running from release/).
                if let Some(same_dir) = exe.parent() {
                    let candidate2 = same_dir.join("mdopener-afm");
                    if candidate2.exists() {
                        return Some(candidate2);
                    }
                }
            }
        }

        None
    }

    // -----------------------------------------------------------------------
    // Lazy sidecar initialisation
    // -----------------------------------------------------------------------

    /// Initialise the sidecar if not already done.
    /// Returns `Ok(model_name)` if available, `Err(reason)` if not.
    pub(super) fn ensure_sidecar(app: &AppHandle) -> Result<String, String> {
        let state = app.state::<AfmState>();
        let mut guard = state.0.lock().map_err(|_| super::state_lock_error())?;

        match &*guard {
            Some(AfmStateInner::Available(proc)) => return Ok(proc.model_name.clone()),
            Some(AfmStateInner::Unavailable(reason)) => return Err(reason.clone()),
            None => {} // fall through to init
        }

        // First call — spawn the sidecar.
        let bin = find_sidecar_binary(app).ok_or_else(super::helper_missing)?;

        let mut child = Command::new(&bin)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit()) // forward Swift stderr to Tauri's stderr
            .spawn()
            .map_err(|e| {
                format!(
                    "Could not start mdopener-afm ({}): {e}. Reinstall Ashlr MD, \
                     then try again.",
                    bin.display()
                )
            })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| super::helper_pipe_missing("stdin"))?;
        let stdout_raw = child
            .stdout
            .take()
            .ok_or_else(|| super::helper_pipe_missing("stdout"))?;
        let mut stdout = BufReader::new(stdout_raw);

        // Read the mandatory init line.
        let mut init_line = String::new();
        stdout.read_line(&mut init_line).map_err(|e| {
            format!(
                "mdopener-afm ended before it answered: {e}. Reinstall Ashlr MD, then try again."
            )
        })?;

        let init: SidecarInit = serde_json::from_str(init_line.trim()).map_err(|e| {
            format!(
                "mdopener-afm answered with something unreadable: {e} (got: \
                 {init_line:?}). Reinstall Ashlr MD, then try again."
            )
        })?;

        if !init.available {
            let reason = init
                .reason
                .unwrap_or_else(super::unavailable_without_reason);
            *guard = Some(AfmStateInner::Unavailable(reason.clone()));
            // Kill the sidecar (it may have already exited, but be tidy).
            let _ = child.wait();
            return Err(reason);
        }

        let model_name = init
            .model
            .unwrap_or_else(|| "Apple Foundation Models".to_string());

        *guard = Some(AfmStateInner::Available(SidecarProcess {
            stdin,
            stdout,
            _child: child,
            model_name: model_name.clone(),
        }));

        Ok(model_name)
    }

    // -----------------------------------------------------------------------
    // Streaming generation
    // -----------------------------------------------------------------------

    pub(super) async fn do_generate(
        app: AppHandle,
        messages: Vec<AfmMsg>,
        request_id: String,
    ) -> Result<(), String> {
        // Ensure the sidecar is running; this may block briefly on first call.
        ensure_sidecar(&app)?;

        let state = app.state::<AfmState>();
        let mut guard = state.0.lock().map_err(|_| super::state_lock_error())?;

        let proc = match &mut *guard {
            Some(AfmStateInner::Available(p)) => p,
            Some(AfmStateInner::Unavailable(r)) => {
                return Err(format!("Apple Foundation Models unavailable: {r}"))
            }
            None => return Err("The on-device model (Apple Foundation Models) has not started yet. Restart Ashlr MD, or pick another AI provider in the AI sidebar.".to_string()),
        };

        // Serialise the request as a single JSON line.
        let req = SidecarRequest {
            id: &request_id,
            messages: &messages,
            stream: true,
        };
        let mut req_line = serde_json::to_string(&req).map_err(super::request_encode_error)?;
        req_line.push('\n');

        proc.stdin
            .write_all(req_line.as_bytes())
            .map_err(|e| super::sidecar_io_error("write to", e))?;
        proc.stdin
            .flush()
            .map_err(|e| super::sidecar_io_error("write to", e))?;

        // Read response lines until we see done=true or error.
        loop {
            let mut line = String::new();
            let n = proc
                .stdout
                .read_line(&mut line)
                .map_err(|e| super::sidecar_io_error("read from", e))?;

            if n == 0 {
                // Sidecar closed stdout unexpectedly.
                return Err("mdopener-afm sidecar closed stdout unexpectedly: the on-device model process exited. Send the request again; if it keeps failing, restart Ashlr MD or pick another AI provider.".to_string());
            }

            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }

            let parsed: SidecarLine = serde_json::from_str(trimmed)
                .map_err(|e| super::sidecar_parse_error(e, trimmed))?;

            // Only process lines belonging to this request.
            if parsed.id.as_deref() != Some(&request_id) {
                // Shouldn't happen (single-request serialisation), but skip safely.
                continue;
            }

            if let Some(delta) = parsed.delta {
                if !delta.is_empty() {
                    let _ = app.emit(
                        "ai://delta",
                        DeltaPayload {
                            request_id: request_id.clone(),
                            delta,
                        },
                    );
                }
            }

            if parsed.done == Some(true) {
                let _ = app.emit("ai://done", DonePayload { request_id });
                return Ok(());
            }

            if let Some(err) = parsed.error {
                return Err(err);
            }
        }
    }
} // mod macos

// ---------------------------------------------------------------------------
// AfmStateInner — visible to lib.rs manage() call on all platforms.
// On non-macOS, this is an empty uninhabited-style enum (never constructed).
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
pub use macos::AfmStateInner;

/// Stub `AfmStateInner` for non-macOS targets.
/// Never instantiated; present so `AfmState` compiles uniformly everywhere.
#[cfg(not(target_os = "macos"))]
pub enum AfmStateInner {
    // No variants — this enum is uninhabited on non-macOS.
    // The Mutex<Option<AfmStateInner>> in AfmState always holds None.
}

// ---------------------------------------------------------------------------
// Tauri commands — public API
// ---------------------------------------------------------------------------

/// Probe Apple Foundation Models availability.
///
/// Returns `Some(model_name)` if available, `None` if not.
/// On non-macOS this always returns `Ok(None)` so the provider chain falls
/// through to Ollama / cloud AI without error.
#[tauri::command]
pub async fn afm_detect(app: AppHandle) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        match macos::ensure_sidecar(&app) {
            Ok(name) => Ok(Some(name)),
            Err(reason) => {
                eprintln!("[afm] not available: {reason}");
                Ok(None) // provider chain falls through
            }
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        // Suppress unused-variable warning; AppHandle is needed for the
        // macOS branch and must be present in the function signature.
        let _ = app;
        Ok(None) // AFM is macOS-only
    }
}

/// Stream a generation from Apple Foundation Models.
///
/// Results arrive via "ai://delta" / "ai://done" / "ai://error" Tauri events,
/// exactly matching the protocol used by `ai_generate` in ai.rs.
///
/// Returns `Ok(())` immediately after spawning the streaming task.
/// On non-macOS this always returns a clear `Err` explaining unavailability
/// so the caller can fall through to the next provider.
#[tauri::command]
pub async fn afm_generate(
    app: AppHandle,
    messages: Vec<AfmMsg>,
    request_id: String,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn(async move {
            if let Err(e) = macos::do_generate(app.clone(), messages, request_id.clone()).await {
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

    #[cfg(not(target_os = "macos"))]
    {
        // Suppress unused-variable warnings for the non-macOS stub.
        let _ = (app, messages, request_id);
        Err(
            "Apple Foundation Models are not available on this platform. \
             Use Ollama or a cloud AI provider instead."
                .to_string(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::sidecar_io_error;

    #[test]
    fn a_sidecar_pipe_failure_names_the_cause_and_the_next_step() {
        let w = sidecar_io_error("write to", "Broken pipe (os error 32)");
        assert!(
            w.starts_with("Could not write to the on-device model's helper process: Broken pipe"),
            "{w}"
        );
        assert!(w.contains("send the request again"), "{w}");
        assert!(w.contains("another AI provider"), "{w}");
        assert!(!w.contains("sidecar"), "{w}");
        assert!(sidecar_io_error("read from", "x").contains("read from the on-device"));
    }

    /// Each of these was a bare internal phrase ("poisoned lock: another
    /// task failed inside", "sidecar has no stdin", "mdopener-afm binary not
    /// found (run ... build.sh first)") shown in the AI sidebar. Each now
    /// names the on-device model, says what to do, and offers the way on
    /// that always works: another provider.
    #[test]
    fn a_helper_that_cannot_start_names_the_fix_and_another_provider() {
        let lock = super::state_lock_error();
        assert!(lock.starts_with("The on-device model stopped"), "{lock}");
        assert!(lock.contains("Restart Ashlr MD"), "{lock}");
        assert!(!lock.contains("poisoned"), "{lock}");

        let missing = super::helper_missing();
        assert!(missing.contains("mdopener-afm) is missing"), "{missing}");
        assert!(missing.contains("Reinstall Ashlr MD"), "{missing}");
        assert!(
            missing
                .contains("in a source checkout, run `bash src-tauri/bins/mdopener-afm/build.sh`"),
            "{missing}"
        );

        let pipe = super::helper_pipe_missing("stdin");
        assert!(pipe.contains("started without stdin"), "{pipe}");
        assert!(pipe.contains("Restart Ashlr MD"), "{pipe}");

        let off = super::unavailable_without_reason();
        assert!(
            off.contains("System Settings > Apple Intelligence & Siri"),
            "{off}"
        );

        let encode = super::request_encode_error("key must be a string");
        assert!(encode.contains("key must be a string"), "{encode}");
        assert!(encode.contains("Send the request again"), "{encode}");

        for said in [lock, missing, pipe, off, encode] {
            assert!(
                said.ends_with("or pick another AI provider in the AI sidebar."),
                "{said}"
            );
            assert!(!said.contains("sidecar"), "{said}");
        }
    }

    /// The Swift helper's reasons are shown as they are, so each must end on
    /// a next step too. "FoundationModels requires macOS 26.0 or later" had
    /// none.
    #[test]
    fn every_reason_the_helper_gives_for_being_unavailable_has_a_next_step() {
        let swift = include_str!("../bins/mdopener-afm/Sources/mdopener-afm/main.swift");
        let reasons: Vec<&str> = swift
            .lines()
            .map(str::trim)
            .filter_map(|l| {
                l.strip_prefix("exitUnavailable(reason: \"")
                    .or_else(|| l.strip_prefix("msg = \""))
            })
            .collect();
        assert_eq!(reasons.len(), 6, "{reasons:?}");
        for reason in reasons {
            assert!(
                reason.contains("pick another AI provider in the AI sidebar")
                    || reason.contains("then restart the app"),
                "{reason}"
            );
        }
        assert!(swift.contains("need macOS 26.0 or later; update macOS in System Settings"));
    }

    /// A helper answer that is not JSON used to be "Failed to parse sidecar
    /// response: <serde words>", which named neither what the line was for
    /// the user nor what to do next.
    #[test]
    fn an_unreadable_sidecar_answer_names_the_next_step() {
        let e = super::sidecar_parse_error("expected `,` at line 1 column 5", "{not json}");
        assert!(e.contains("on-device model's answer"), "{e}");
        assert!(e.contains("line: \"{not json}\""), "{e}");
        assert!(e.contains("Send the request again"), "{e}");
        assert!(e.contains("another AI provider"), "{e}");
    }
}

/// The JSON-Lines protocol with the `mdopener-afm` Swift sidecar is the
/// contract: a rename or a lost field on either side fails silently at
/// runtime (the sidecar skips a request it cannot decode; the app skips a
/// line it cannot parse). These pin the shapes both sides agreed on (see
/// the protocol comment at the top of `Sources/mdopener-afm/main.swift`).
#[cfg(all(test, target_os = "macos"))]
mod wire_tests {
    use super::macos::{SidecarInit, SidecarLine, SidecarRequest};
    use super::AfmMsg;

    /// A request is exactly `id`, `messages` and `stream` — the three
    /// fields `AFMRequest` decodes — and each message is `role`+`content`.
    #[test]
    fn a_request_serializes_to_the_sidecars_wire_shape() {
        let messages = vec![
            AfmMsg {
                role: "system".into(),
                content: "Be terse.".into(),
            },
            AfmMsg {
                role: "user".into(),
                content: "Say \"hi\"\nline two".into(),
            },
        ];
        let req = SidecarRequest {
            id: "req-1",
            messages: &messages,
            stream: true,
        };
        let json: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&req).unwrap()).unwrap();
        let obj = json.as_object().unwrap();
        let keys: std::collections::BTreeSet<&str> = obj.keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            ["id", "messages", "stream"].into_iter().collect(),
            "{json}"
        );
        assert_eq!(json["id"], "req-1");
        assert_eq!(json["stream"], true);
        assert_eq!(
            json["messages"],
            serde_json::json!([
                {"role": "system", "content": "Be terse."},
                {"role": "user", "content": "Say \"hi\"\nline two"},
            ]),
            "{json}"
        );
    }

    /// The startup line parses in both shapes the sidecar writes: the
    /// available banner with its model name, and the unavailable line with
    /// its human-readable reason (or without one, which the app defaults).
    #[test]
    fn the_init_line_parses_in_both_shapes() {
        let init: SidecarInit =
            serde_json::from_str(r#"{"available":true,"model":"Apple Foundation Models"}"#)
                .unwrap();
        assert!(init.available);
        assert_eq!(init.model.as_deref(), Some("Apple Foundation Models"));
        assert_eq!(init.reason, None);

        let init: SidecarInit =
            serde_json::from_str(r#"{"available":false,"reason":"requires macOS 26"}"#).unwrap();
        assert!(!init.available);
        assert_eq!(init.reason.as_deref(), Some("requires macOS 26"));

        let init: SidecarInit = serde_json::from_str(r#"{"available":false}"#).unwrap();
        assert!(!init.available);
        assert_eq!(init.reason, None);
    }

    /// Each response line is `id` plus one of `delta`, `done` or `error`;
    /// the id is what the reader matches on, and a line for another id is
    /// skipped. Unknown keys (the init line's `available`/`model`, or any
    /// the sidecar adds) are skipped, so a newer sidecar still parses.
    #[test]
    fn response_lines_parse_delta_done_and_error_by_id() {
        let line: SidecarLine = serde_json::from_str(r#"{"id":"r1","delta":"tok"}"#).unwrap();
        assert_eq!(line.id.as_deref(), Some("r1"));
        assert_eq!(line.delta.as_deref(), Some("tok"));
        assert_eq!(line.done, None);
        assert_eq!(line.error, None);

        let line: SidecarLine = serde_json::from_str(r#"{"id":"r1","done":true}"#).unwrap();
        assert_eq!(line.done, Some(true));

        let line: SidecarLine = serde_json::from_str(r#"{"id":"r1","error":"boom"}"#).unwrap();
        assert_eq!(line.error.as_deref(), Some("boom"));

        // The init line read as a response: unknown keys skipped, all
        // fields None — it cannot be mistaken for a delta of any request.
        let line: SidecarLine =
            serde_json::from_str(r#"{"available":true,"model":"Apple Foundation Models"}"#)
                .unwrap();
        assert_eq!(line.id, None);
        assert_eq!(line.delta, None);
        assert_eq!(line.done, None);
        assert_eq!(line.error, None);

        // A sidecar that adds fields still parses.
        let line: SidecarLine =
            serde_json::from_str(r#"{"id":"r1","delta":"x","v2":{"a":1}}"#).unwrap();
        assert_eq!(line.delta.as_deref(), Some("x"));
    }

    /// A message round-trips as `role`/`content` only — the shape
    /// `AFMMessage` decodes on the Swift side.
    #[test]
    fn a_message_is_role_and_content_only() {
        let msg = AfmMsg {
            role: "assistant".into(),
            content: "answer".into(),
        };
        let json: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&msg).unwrap()).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"role": "assistant", "content": "answer"})
        );
        let back: AfmMsg = serde_json::from_value(json).unwrap();
        assert_eq!(
            (back.role.as_str(), back.content.as_str()),
            ("assistant", "answer")
        );
    }
}
