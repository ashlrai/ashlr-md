//! Ashlr MD MCP server — stdio JSON-RPC 2.0 bridge for coding agents.
//!
//! Implements the [Model Context Protocol](https://modelcontextprotocol.io/)
//! over stdin/stdout so tools like Claude Code can drive Ashlr MD as a tool.
//!
//! ## IPC
//! The running Ashlr MD app starts a loopback HTTP server and writes its port
//! to `~/.mdopener/ipc-port`.  This binary reads that file to find the app.
//! If the file is absent, tools that need the app return an error. `open_file`
//! can launch the app via the `mdopener://` URL scheme. `diff_documents`,
//! `edit_canvas`, `list_ai_actions`, the two conversation tools, and
//! `export_text` / `export_metadata` given a `path` work without the app, and
//! `search_vault` given a `vault` directory greps it on disk when the app is
//! unreachable. `get_user_annotations` reads tasks and saved review verdicts
//! from disk when the app is unreachable.
//!
//! ## Protocol subset implemented
//!   initialize      → capability handshake
//!   notifications/* → no reply (as does any request without an `id`)
//!   batches         → one array reply (2025-03-26 requires accepting them)
//!   ping            → {"result":{}}
//!   tools/list, tools/call
//!   resources/list, resources/templates/list, resources/read
//!   prompts/list, prompts/get   (summarize, review_plan, improve_writing)
//!
//! ## Tools
//! The authoritative catalog and ordering come from `tool_registry()` in
//! `lib.rs`. The user-facing table is in `docs/AGENTS.md`; run
//! `python3 scripts/check-docs.py` from the repository root to check it.
//!
//! `export_markdown_archive`, `export_canvas_graph` and `batch_export_format`
//! are no longer listed: the app never implemented them. Calling one returns
//! an `isError` result saying so (`UNAVAILABLE_TOOLS` in `lib.rs`).
//!
//! ## Resources
//!   mdopener://current, text://vault-search?q=…, mdopener://recent-documents,
//!   and file://<path> for each vault file. `export:current` is not served;
//!   reading it returns a -32002 error.

use std::io::{self, BufRead, IsTerminal as _, Write};

use mdopener_mcp::{
    dispatch, invalid_envelope, IpcClient, RealIpcClient, Request, Response, MAX_DOCUMENT_BYTES,
};
use serde_json::Value;

// The `~` expansion `mdopener_dir` delegates to (shared with the app).
#[path = "../../../src/expand_home.rs"]
#[allow(dead_code)]
mod expand_home;
// The `~/.mdopener` layout, shared with the app crate and lib.rs (which
// includes the same file for the session tools). This binary only asks for
// the root and the ipc-port path.
#[path = "../../../src/mdopener_dir.rs"]
#[allow(dead_code)]
mod mdopener_dir;
// The panic hook and the stdout write every CLI binary shares
// (mdopen includes the same file).
#[path = "../../../src/cli_output.rs"]
mod cli_output;
use cli_output::{has_debug_flag, install_quiet_panic_hook, print_stdout};

const HELP: &str = "mdopener-mcp: MCP server for Ashlr MD (stdio JSON-RPC 2.0)

USAGE:
    mdopener-mcp               serve MCP on stdin/stdout (launched by an MCP client)
    mdopener-mcp --version [--json]
                               print the version
    mdopener-mcp --help [--json]
                               print this help
    mdopener-mcp --export-tool-schema [--json]
                               print tool names and input schemas as JSON, then exit
    mdopener-mcp --ashlr-handshake [--json]
                               print the Ashlr companion handshake (JSON)
    mdopener-mcp doctor [--json]
                               check local inference (localInference in ~/.ashlr/config.json):
                               loopback-only GET of the model list, no key, 3 s; and the
                               offline check (verified when offline is on and a loopback
                               server answered)
    mdopener-mcp doctor --fix [--apply] [--json]
                               preview (or with --apply make) repairs to ~/.mdopener
    mdopener-mcp setup --local [--json]
                               find Ollama and oMLX on loopback and print the exact model
                               pull command and config block; downloads and writes nothing

Pass --debug to include full stack traces on internal errors (hidden by default).
Other arguments are ignored: the server still starts and names them on stderr.

Register it with your MCP client by its full path, for example:
    claude mcp add --scope user ashlr-md /path/to/mdopener-mcp
or click Connect in Ashlr MD under Preferences > AI agents (MCP). Guide:
https://github.com/ashlrai/ashlr-md/blob/main/docs/AGENTS.md
";

/// Where the agent guide is published: an installed `mdopener-mcp` has no
/// `docs/` folder next to it, so `docs/AGENTS.md` alone named nothing.
const AGENTS_GUIDE: &str = "https://github.com/ashlrai/ashlr-md/blob/main/docs/AGENTS.md";

/// Informational CLI responses use the same version markers as doctor/setup.
#[derive(serde::Serialize)]
#[serde(tag = "kind")]
enum CliOutput<'a> {
    #[serde(rename = "ashlr.help")]
    Help { help: &'a str },
    #[serde(rename = "ashlr.version")]
    Version { version: &'a str },
    #[serde(rename = "ashlr.tool-schema")]
    ToolSchema {
        #[serde(flatten)]
        contract: Value,
    },
}

impl CliOutput<'_> {
    fn json(self) -> String {
        #[derive(serde::Serialize)]
        struct Report<T> {
            schema_version: u32,
            tool: &'static str,
            #[serde(flatten)]
            output: T,
        }
        let report = Report {
            schema_version: 1,
            tool: "ashlr-md",
            output: self,
        };
        format!(
            "{}\n",
            serde_json::to_string(&report).expect("CLI report is JSON")
        )
    }
}

fn strip_debug_flag(args: Vec<String>) -> (Vec<String>, bool) {
    let debug = has_debug_flag(&args);
    if !debug {
        return (args, false);
    }
    let mut after_sep = false;
    let filtered = args
        .into_iter()
        .filter(|a| {
            if a == "--" {
                after_sep = true;
                return true;
            }
            after_sep || a != "--debug"
        })
        .collect();
    (filtered, true)
}

fn main() {
    // Informational flags answer and exit instead of blocking on stdin.
    // Any other argument is still ignored, so an old client config that
    // passes one keeps working, but it is named on stderr (stdout carries
    // only JSON-RPC) so a mistyped `--verison` does not pass unnoticed.
    // Read as OS strings: `std::env::args` panics on an argument that is not
    // valid UTF-8, which stopped the server before it served anything. Such
    // an argument is ignored and named (lossily) like any other.
    let mut ignored = Vec::new();
    let raw_args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let (args, debug) = strip_debug_flag(raw_args);
    install_quiet_panic_hook(debug);
    let json = args.iter().any(|a| a == "--json");
    let command: Vec<_> = args.iter().filter(|a| *a != "--json").collect();
    if command.len() == 1 && command[0] == "--export-tool-schema" {
        let contract = mdopener_mcp::tool_contract();
        let out = if json {
            CliOutput::ToolSchema { contract }.json()
        } else {
            format!(
                "{}\n",
                serde_json::to_string_pretty(&contract).expect("tool contract is JSON")
            )
        };
        std::process::exit(print_stdout(&out));
    }
    // Companion handshake (docs/ashlr-handshake.md): one JSON line, before stdin.
    if mdopener_mcp::handshake::requested(&args) {
        let app_running = mdopener_dir::ipc_port_path().is_some_and(|p| p.exists());
        let line = mdopener_mcp::handshake::build_with(
            env!("CARGO_PKG_VERSION"),
            app_running,
            mdopener_mcp::local_inference_probe::config_check(),
        );
        std::process::exit(print_stdout(&format!("{line}\n")));
    }
    // `setup --local [--json]`: find local model servers, print the commands
    // to finish (downloads and writes nothing), before stdin.
    if args.first().is_some_and(|a| a == "setup") {
        let (out, err, code) = mdopener_mcp::offline::setup(&args[1..]);
        if !err.is_empty() {
            eprint!("{err}");
        }
        let status = print_stdout(&out);
        std::process::exit(if code != 0 { code } else { status });
    }
    // `doctor --fix [--apply] [--json]` (docs/doctor-fix.md), before stdin.
    // `doctor [--json]` without --fix/--apply/--help: the local inference
    // probe and the offline check.
    if args.first().is_some_and(|a| a == "doctor") && args[1..].iter().all(|a| a == "--json") {
        let (out, code) = mdopener_mcp::offline::doctor(args[1..].iter().any(|a| a == "--json"));
        let status = print_stdout(&out);
        std::process::exit(if code != 0 { code } else { status });
    }
    if args.first().is_some_and(|a| a == "doctor") {
        let root = mdopener_dir::root();
        let (out, err, code) = mdopener_mcp::doctor_fix::run(&args[1..], root.as_deref());
        if !err.is_empty() {
            eprint!("{err}");
        }
        let status = print_stdout(&out);
        std::process::exit(if code != 0 { code } else { status });
    }
    for arg in args {
        match arg.as_str() {
            "--version" | "-V" => {
                let version = env!("CARGO_PKG_VERSION");
                let out = if json {
                    CliOutput::Version { version }.json()
                } else {
                    format!("mdopener-mcp {version}\n")
                };
                std::process::exit(print_stdout(&out));
            }
            "--help" | "-h" => {
                let out = if json {
                    CliOutput::Help { help: HELP }.json()
                } else {
                    HELP.into()
                };
                std::process::exit(print_stdout(&out));
            }
            _ => ignored.push(arg),
        }
    }
    // stdout is the protocol channel: everything said to a human is stderr.
    for note in startup_notes(&ignored, io::stdin().is_terminal()) {
        eprintln!("{note}");
    }

    serve(io::stdin().lock(), io::stdout().lock(), &RealIpcClient);
}

/// Largest JSON-RPC message (one stdin line) the server reads: room for a
/// 16 MiB document ([`MAX_DOCUMENT_BYTES`]) JSON-escaped several times over,
/// as `replace_document` or `set_content` may carry. A longer line used to be
/// read whole into memory, however long it grew.
const MAX_REQUEST_LINE_BYTES: usize = 4 * MAX_DOCUMENT_BYTES as usize;

/// The request every protocol error points at: a client (or a person piping
/// by hand) that got the framing wrong sees one line that works.
const EXAMPLE_REQUEST: &str = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;

/// A line buffer up to this size is reused for the next request; a larger
/// one is dropped after the line is answered so one big request does not
/// stay allocated for the life of the session.
const LINE_BUF_KEEP_BYTES: usize = 1024 * 1024;

/// Answer each newline-delimited JSON-RPC message read from `input` on
/// `output`, until `input` ends or cannot be read.
///
/// A line that is not UTF-8 is answered with a `-32700` parse error and the
/// session goes on. It used to be read with `BufRead::lines`, whose
/// `InvalidData` error ended the loop, so one stray byte from a client shut
/// the server down without a word and every later request went unanswered.
fn serve(input: impl BufRead, output: impl Write, ipc: &dyn IpcClient) {
    serve_bounded(input, output, ipc, MAX_REQUEST_LINE_BYTES);
}

/// [`serve`] with the line limit as a parameter. A line longer than `limit`
/// bytes is skipped to its end without being kept (memory stays bounded) and
/// answered with a `-32600` error; the session goes on.
fn serve_bounded(
    mut input: impl BufRead,
    mut output: impl Write,
    ipc: &dyn IpcClient,
    limit: usize,
) {
    let mut buf = Vec::new();
    loop {
        if buf.capacity() > LINE_BUF_KEEP_BYTES {
            buf = Vec::new();
        }
        buf.clear();
        let reply = match read_line_bounded(&mut input, &mut buf, limit) {
            Ok(Line::End) | Err(_) => break,
            Ok(Line::TooLong) => Some(to_line(&Response::err(
                Value::Null,
                -32600,
                format!(
                    "Invalid Request: the message is longer than {limit} bytes. Split the \
                     work into smaller requests, each on its own line."
                ),
            ))),
            Ok(Line::Read) => match std::str::from_utf8(&buf) {
                Ok(line) if line.trim().is_empty() => continue,
                Ok(line) => handle_line(line, ipc),
                Err(e) => Some(to_line(&Response::err(
                    Value::Null,
                    -32700,
                    format!(
                        "Parse error: the message is not valid UTF-8 ({e}). Encode the \
                         request as UTF-8 and send it again."
                    ),
                ))),
            },
        };
        // Notifications (and batches made only of notifications) get no reply.
        if let Some(mut out) = reply {
            out.push('\n');
            let _ = output.write_all(out.as_bytes());
            let _ = output.flush();
        }
    }
}

/// What [`read_line_bounded`] found.
#[derive(Debug, PartialEq)]
enum Line {
    /// A line (with its newline, unless it was the last) is in the buffer.
    Read,
    /// The line ran past the limit; it was read to its end and dropped.
    TooLong,
    /// The input ended before any byte.
    End,
}

/// `read_until(b'\n')` that keeps at most `limit` bytes of a line (its
/// newline not counted). Past that the rest of the line is read and thrown
/// away, so a client that never sends a newline cannot grow the buffer.
fn read_line_bounded(
    input: &mut impl BufRead,
    buf: &mut Vec<u8>,
    limit: usize,
) -> io::Result<Line> {
    let mut too_long = false;
    let mut any = false;
    loop {
        let chunk = match input.fill_buf() {
            Ok(c) => c,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if chunk.is_empty() {
            break;
        }
        any = true;
        let (take, done) = match chunk.iter().position(|&b| b == b'\n') {
            Some(i) => (i + 1, true),
            None => (chunk.len(), false),
        };
        if !too_long {
            let content = if done { take - 1 } else { take };
            if buf.len() + content > limit {
                too_long = true;
                buf.clear();
            } else {
                buf.extend_from_slice(&chunk[..take]);
            }
        }
        input.consume(take);
        if done {
            break;
        }
    }
    Ok(if too_long {
        Line::TooLong
    } else if any {
        Line::Read
    } else {
        Line::End
    })
}

/// What to tell a human on stderr before serving: a one-line warning naming
/// ignored arguments, and, when stdin is a terminal (someone ran the binary by
/// hand), a hint that it is an MCP stdio server waiting for JSON-RPC.
fn startup_notes(ignored: &[String], stdin_is_terminal: bool) -> Vec<String> {
    let mut notes = Vec::new();
    if !ignored.is_empty() {
        notes.push(format!(
            "mdopener-mcp: ignoring unknown argument{} {}; serving MCP on stdin/stdout (see --help)",
            if ignored.len() == 1 { "" } else { "s" },
            ignored
                .iter()
                .map(|a| format!("`{a}`"))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    if stdin_is_terminal {
        notes.push(format!(
            "mdopener-mcp: this is an MCP stdio server: it reads JSON-RPC requests on stdin. \
             Register it with your MCP client (see {AGENTS_GUIDE}), or run --help. Ctrl-D exits."
        ));
    }
    notes
}

/// Answer one stdin line: a JSON-RPC request, a notification, or (protocol
/// 2025-03-26, which servers MUST accept) a batch array of them. Returns the
/// serialized reply, or `None` when nothing must be sent back.
fn handle_line(line: &str, ipc: &dyn IpcClient) -> Option<String> {
    let value: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => {
            return Some(to_line(&Response::err(
                Value::Null,
                -32700,
                format!(
                    "Parse error: {e}. Send each JSON-RPC 2.0 message as one line of JSON \
                     with no line breaks inside it, e.g. {EXAMPLE_REQUEST}"
                ),
            )))
        }
    };
    match value {
        Value::Array(items) if items.is_empty() => Some(to_line(&Response::err(
            Value::Null,
            -32600,
            "Invalid Request: empty batch. Put at least one request in the array, or send a \
             single request object.",
        ))),
        Value::Array(items) => {
            let replies: Vec<String> = items
                .into_iter()
                .filter_map(|m| handle_message(m, ipc))
                .map(|r| r.serialize())
                .collect();
            (!replies.is_empty()).then(|| format!("[{}]", replies.join(",")))
        }
        single => handle_message(single, ipc).map(|r| r.serialize()),
    }
}

/// A reply to write back: a normal [`Response`] serialized through serde, or
/// a pre-serialized line for a reply whose body never changes (`tools/list`:
/// its large result used to be deep-cloned and re-serialized on every call).
enum Reply {
    Rpc(Response),
    Raw(String),
}

impl Reply {
    /// The reply as one JSON-RPC line — the same text serde produced before.
    fn serialize(&self) -> String {
        match self {
            Reply::Rpc(r) => to_line(r),
            Reply::Raw(s) => s.clone(),
        }
    }
}

/// Answer one JSON-RPC message. A well-formed message without an `id` is a
/// notification and gets no reply; a malformed one gets `-32600` carrying its
/// `id` when it has one, so the client waiting on that id is not left hanging.
fn handle_message(message: Value, ipc: &dyn IpcClient) -> Option<Reply> {
    if let Some(invalid) = invalid_envelope(&message) {
        return Some(Reply::Rpc(invalid));
    }
    let id = message.get("id").cloned();
    // tools/list's answer never changes: a pre-serialized reply keeps the
    // call from cloning and re-serializing the whole registry every time.
    // (A `tools/list` notification has no id and falls through to the typed
    // parse, which answers nothing; so does a message without `jsonrpc`,
    // which the parse refuses.)
    if let Some(id) = id.as_ref() {
        if message.get("jsonrpc").is_some()
            && message.get("method").and_then(Value::as_str) == Some("tools/list")
        {
            return Some(Reply::Raw(mdopener_mcp::tools_list_reply(id)));
        }
    }
    match serde_json::from_value::<Request>(message) {
        Ok(req) => {
            let is_notification = id.is_none();
            let response = dispatch(req, ipc);
            if is_notification {
                None
            } else {
                response.map(Reply::Rpc)
            }
        }
        Err(e) => Some(Reply::Rpc(Response::err(
            id.unwrap_or(Value::Null),
            -32600,
            format!(
                "Invalid Request: {e}. A request needs `\"jsonrpc\":\"2.0\"`, an `id` and a \
                 string `method`, e.g. {EXAMPLE_REQUEST}"
            ),
        ))),
    }
}

fn to_line(response: &Response) -> String {
    serde_json::to_string(response).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::{serve, serve_bounded, startup_notes, AGENTS_GUIDE, HELP};
    use mdopener_mcp::IpcClient;
    use serde_json::Value;

    /// An app that is never running: these tests only need the protocol.
    struct NoApp;
    impl IpcClient for NoApp {
        fn get(&self, _: &str) -> Result<Value, String> {
            Err("~/.mdopener/ipc-port not found".to_string())
        }
        fn post(&self, _: &str, _: Value) -> Result<Value, String> {
            Err("~/.mdopener/ipc-port not found".to_string())
        }
    }

    fn replies(input: &[u8]) -> Vec<Value> {
        let mut out = Vec::new();
        serve(input, &mut out, &NoApp);
        String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }

    /// "Parse error: expected value at line 1 column 2", "Invalid Request:
    /// empty batch" and "Invalid Request: missing field `method`" said what
    /// was wrong but not what a working message looks like; someone piping
    /// JSON by hand (pretty-printed, so split across lines) had no way on.
    #[test]
    fn a_malformed_message_is_answered_with_what_to_send_instead() {
        let got = replies(b"{not json\n[]\n{\"jsonrpc\":\"2.0\",\"id\":5}\n");
        assert_eq!(got.len(), 3, "{got:?}");
        let message = |i: usize| got[i]["error"]["message"].as_str().unwrap().to_string();
        let example = r#"e.g. {"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;

        assert_eq!(got[0]["error"]["code"], -32700);
        assert!(message(0).starts_with("Parse error: "), "{}", message(0));
        assert!(message(0).contains("one line of JSON"), "{}", message(0));
        assert!(message(0).ends_with(example), "{}", message(0));

        assert_eq!(got[1]["error"]["code"], -32600);
        assert_eq!(
            message(1),
            "Invalid Request: empty batch. Put at least one request in the array, or send a \
             single request object."
        );

        assert_eq!(got[2]["error"]["code"], -32600);
        assert_eq!(got[2]["id"], 5);
        assert!(
            message(2).starts_with("Invalid Request: missing field `method`"),
            "{}",
            message(2)
        );
        assert!(message(2).ends_with(example), "{}", message(2));
    }

    #[test]
    fn a_line_that_is_not_utf8_gets_a_parse_error_and_the_session_goes_on() {
        let mut input = b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n".to_vec();
        input.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"p\xffing\"}\n");
        input.extend_from_slice(b"\n{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"ping\"}");
        let got = replies(&input);
        assert_eq!(got.len(), 3, "{got:?}");
        assert_eq!(got[0]["id"], 1);
        assert_eq!(got[0]["result"], serde_json::json!({}));
        assert_eq!(got[1]["id"], Value::Null);
        assert_eq!(got[1]["error"]["code"], -32700);
        let msg = got[1]["error"]["message"].as_str().unwrap();
        assert!(msg.contains("not valid UTF-8"), "{msg}");
        assert!(
            msg.ends_with("Encode the request as UTF-8 and send it again."),
            "{msg}"
        );
        // The request after the bad line is still answered (it has no
        // trailing newline: the last line of a closed stdin).
        assert_eq!(got[2]["id"], 3);
        assert_eq!(got[2]["result"], serde_json::json!({}));
    }

    /// A request line had no size limit: a client that sent a huge line (or
    /// one without a newline) grew the buffer without bound. A line past the
    /// limit is now dropped and answered with a JSON-RPC error on stdout, and
    /// the requests around it are still answered.
    #[test]
    fn an_oversized_line_gets_an_invalid_request_error_and_the_session_goes_on() {
        let ping = |id: u32| format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"method\":\"ping\"}}\n");
        let limit = ping(1).len() + 8;
        let mut input = ping(1).into_bytes();
        input.extend_from_slice(&[b' '; 70_000]);
        input.extend_from_slice(ping(2).as_bytes());
        input.extend_from_slice(ping(3).as_bytes());
        // A last oversized line with no newline (a closed stdin).
        input.extend_from_slice(&[b'x'; 70_000]);
        let mut out = Vec::new();
        serve_bounded(&input[..], &mut out, &NoApp, limit);
        let text = String::from_utf8(out).unwrap();
        let got: Vec<Value> = text
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(got.len(), 4, "{text}");
        assert_eq!(got[0]["id"], 1);
        assert_eq!(got[1]["id"], Value::Null);
        assert_eq!(got[1]["error"]["code"], -32600);
        let msg = got[1]["error"]["message"].as_str().unwrap();
        assert!(msg.contains(&format!("longer than {limit} bytes")), "{msg}");
        assert!(
            msg.ends_with("Split the work into smaller requests, each on its own line."),
            "{msg}"
        );
        assert_eq!(got[2]["id"], 3);
        assert_eq!(got[2]["result"], serde_json::json!({}));
        assert_eq!(got[3]["error"]["code"], -32600);
        // A line exactly at the limit (newline not counted) is still served.
        let exact = ping(4);
        let mut out = Vec::new();
        serve_bounded(exact.as_bytes(), &mut out, &NoApp, exact.len() - 1);
        let reply: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(reply["id"], 4, "{reply}");
    }

    #[test]
    fn crlf_lines_and_notifications_are_handled_as_before() {
        let input = b"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\r\n\
                      {\"jsonrpc\":\"2.0\",\"id\":\"a\",\"method\":\"ping\"}\r\n";
        let got = replies(input);
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(got[0]["id"], "a");
    }

    #[test]
    fn startup_notes_warn_once_and_hint_only_on_a_terminal() {
        assert!(startup_notes(&[], false).is_empty());
        let args = ["--verison".to_string(), "x".to_string()];
        let notes = startup_notes(&args, false);
        assert_eq!(notes.len(), 1, "{notes:?}");
        assert!(
            notes[0].contains("ignoring unknown arguments `--verison`, `x`"),
            "{notes:?}"
        );
        let notes = startup_notes(&[], true);
        assert_eq!(notes.len(), 1, "{notes:?}");
        assert!(notes[0].contains("MCP stdio server"), "{notes:?}");
        assert_eq!(startup_notes(&args, true).len(), 2);
    }

    /// `--help` and the terminal hint said "see docs/AGENTS.md", a path an
    /// installed server has nowhere near it. Both name the published guide,
    /// and `--help` shows a registration command.
    #[test]
    fn help_and_hint_point_at_the_published_guide() {
        assert!(HELP.contains(AGENTS_GUIDE), "{HELP}");
        assert!(
            HELP.contains("claude mcp add --scope user ashlr-md "),
            "{HELP}"
        );
        assert!(HELP.contains("Preferences > AI agents (MCP)"), "{HELP}");
        for text in [HELP.to_string(), startup_notes(&[], true).join("\n")] {
            assert!(!text.contains("see docs/AGENTS.md"), "{text}");
        }
        assert!(startup_notes(&[], true)[0].contains(AGENTS_GUIDE));
    }

    #[test]
    fn strip_debug_flag_keeps_non_debug_args_and_respects_double_dash() {
        let s = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(
            super::strip_debug_flag(s(&["--debug", "doctor", "--json"])),
            (s(&["doctor", "--json"]), true)
        );
        assert_eq!(
            super::strip_debug_flag(s(&["doctor", "--debug"])),
            (s(&["doctor"]), true)
        );
        assert_eq!(
            super::strip_debug_flag(s(&["doctor", "--json"])),
            (s(&["doctor", "--json"]), false)
        );
        assert_eq!(
            super::strip_debug_flag(s(&["--", "--debug"])),
            (s(&["--", "--debug"]), false)
        );
        assert!(HELP.contains("--debug"), "{HELP}");
    }
}
