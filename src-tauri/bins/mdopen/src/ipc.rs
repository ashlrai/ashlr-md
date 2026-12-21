//! Open a file through the running app's loopback IPC server (`POST /open`),
//! the same channel `mdopener-mcp` uses. This works where the `mdopener://`
//! URL scheme does not: on Linux the scheme is often unregistered (AppImage,
//! a dev build), or there is no `xdg-open`, yet the app is running.
//!
//! The app writes its port to `~/.mdopener/ipc-port` and a bearer token to
//! `~/.mdopener/ipc-token` on startup and removes them on exit.

use std::io::{Read as _, Write as _};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

const CONNECT_TIMEOUT: Duration = Duration::from_millis(500);
/// How long to wait for the app's answer. `/open` answers only once the
/// window has opened the document or given up (`EDIT_ROUNDTRIP_TIMEOUT`, 4 s,
/// in src-tauri/src/ipc.rs), so this must outlast that: hanging up first
/// reports an open that was about to succeed as a failure. Running out of it
/// is reported as [`Failure::Failed`], never retried through the URL scheme
/// (which would open the file a second time).
const IO_TIMEOUT: Duration = Duration::from_secs(6);
/// Most bytes of the app's answer read: the 64 MiB `mdopener-mcp` reads of an
/// HTTP answer (`MAX_HTTP_RESPONSE_BYTES`). `/open` answers a few bytes of
/// JSON; without a cap a peer on the port that kept sending (the timeout
/// applies to each read, not the whole answer) grew memory without bound.
const MAX_REPLY_BYTES: u64 = 64 * 1024 * 1024;

/// Why an empty `~/.mdopener/ipc-token` stops the open, and what to do. It
/// used to stop at "is empty", with no next step. Same wording as `mdopener-mcp`'s
/// `IPC_TOKEN_EMPTY`, without its final period (the caller ends the sentence).
const TOKEN_EMPTY: &str = "~/.mdopener/ipc-token is empty, so Ashlr MD has not finished \
     starting. Retry once it has finished launching, or restart Ashlr MD if the token \
     stays empty";

/// The user's home directory, as the app (via `dirs::home_dir`) sees it.
pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|h| !h.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|h| !h.is_empty()))
        .map(PathBuf::from)
}

/// Ask the running app to open `abs_path`. `Err` says why it could not: the
/// app is not running or the token was refused (the caller then falls back to
/// the URL scheme, and after a refused token still reports it), the app
/// refused the file, or the app was reached but
/// failed or did not answer in time.
pub fn open(home: &Path, abs_path: &str, mode: Option<&str>) -> Result<(), Failure> {
    send_open(home, abs_path, mode).map_err(Failure::Unreachable)?
}

/// The app's port answered HTTP 401: the token in `~/.mdopener/ipc-token`
/// is stale, or another Ashlr MD instance holds the port. Restarting the app
/// writes a new port and token.
pub const AUTH_FAILED: &str = "IPC auth failed: Ashlr MD refused the token in \
~/.mdopener/ipc-token (HTTP 401), which is stale or belongs to another Ashlr MD instance; quit \
every Ashlr MD window and start it again, which writes a new token";

/// A window that answered `ok: false` with no reason. It used to stop at
/// "Ashlr MD could not open the file", naming nothing to check.
const GAVE_NO_REASON: &str = "Ashlr MD could not open the file and gave no reason; check its \
     window for a message, then run mdopen again";

/// What to do after a 5xx from the app. The open may still land (the app was
/// reached), so the first step is to look, not to retry.
const SERVER_ERROR_NEXT: &str = "It may still open the file, so check its window; if it did \
     not, quit Ashlr MD, start it again and run mdopen again";

/// A 4xx from the app with no reason in its body. The app's own refusals
/// all carry one, so a bare code is most likely an `mdopen` and an app from
/// different releases. It used to stop at "Ashlr MD refused the file (HTTP
/// 404)".
fn refused_without_reason(code: u16) -> String {
    format!(
        "Ashlr MD refused the file (HTTP {code}) without saying why; mdopen and the running \
         app may be from different releases, so install the latest of both from {}, then run \
         mdopen again",
        crate::RELEASES_URL
    )
}

/// Why [`open`] did not open the file.
#[derive(Debug, PartialEq, Eq)]
pub enum Failure {
    /// The app could not be reached or did not accept the token; the URL
    /// scheme may still reach (or start) it.
    Unreachable(String),
    /// The running app refused the request, with its reason. The URL scheme
    /// would reach the same app, so there is nothing to fall back to.
    Refused(String),
    /// The app was reached but answered with a server error, or did not
    /// answer within [`IO_TIMEOUT`]. It may still open the file, so retrying
    /// through the URL scheme could report a false success or open it twice.
    Failed(String),
}

/// POST `/open`. The outer `Err` is an unreachable app; the inner result is
/// the app's answer.
fn send_open(
    home: &Path,
    abs_path: &str,
    mode: Option<&str>,
) -> Result<Result<(), Failure>, String> {
    let dir = home.join(".mdopener");
    let port: u16 = std::fs::read_to_string(dir.join("ipc-port"))
        .map_err(|_| "Ashlr MD is not running (no ~/.mdopener/ipc-port)".to_string())?
        .trim()
        .parse()
        .map_err(|e| format!("~/.mdopener/ipc-port does not hold a port number ({e}); quit Ashlr MD and start it again, which rewrites it"))?;
    let token = std::fs::read_to_string(dir.join("ipc-token"))
        .map_err(|_| "no ~/.mdopener/ipc-token, so Ashlr MD has not finished starting; wait a few seconds and retry, or restart Ashlr MD".to_string())?
        .trim()
        .to_string();
    if token.is_empty() {
        return Err(TOKEN_EMPTY.to_string());
    }

    let body = serde_json::json!({ "path": abs_path, "mode": mode }).to_string();
    let request = format!(
        "POST /open HTTP/1.0\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT)
        .map_err(|e| format!("Ashlr MD is not reachable at {addr}: {e}; ~/.mdopener/ipc-port is stale from a quit or crashed app, so start Ashlr MD again to rewrite it"))?;
    stream.set_read_timeout(Some(IO_TIMEOUT)).ok();
    stream.set_write_timeout(Some(IO_TIMEOUT)).ok();
    // From here on the app has (or may have) the request: a failure is
    // reported, never retried through the URL scheme.
    if let Err(e) = stream.write_all(request.as_bytes()) {
        return Ok(Err(Failure::Failed(format!(
            "the connection to Ashlr MD at {addr} failed while sending the request: {e}; restart Ashlr MD and retry"
        ))));
    }
    let mut raw = Vec::new();
    if let Err(e) = (&mut stream)
        .take(MAX_REPLY_BYTES + 1)
        .read_to_end(&mut raw)
    {
        let why = if matches!(
            e.kind(),
            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
        ) {
            format!(
                "Ashlr MD did not answer within {} s; it may still open the file, so check its window before running mdopen again",
                IO_TIMEOUT.as_secs()
            )
        } else {
            format!("the connection to Ashlr MD failed while waiting for its answer: {e}; check its window, then retry")
        };
        return Ok(Err(Failure::Failed(why)));
    }
    if raw.len() as u64 > MAX_REPLY_BYTES {
        return Ok(Err(Failure::Failed(format!(
            "the answer from {addr} is more than {} MiB, so it was not read; whatever \
             listens there may not be Ashlr MD",
            MAX_REPLY_BYTES / (1024 * 1024)
        ))));
    }

    let text = String::from_utf8_lossy(&raw);
    let Some(status) = text
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
    else {
        return Ok(Err(Failure::Failed(
            "Ashlr MD's IPC server sent no HTTP status; something else may hold the port in ~/.mdopener/ipc-port, so quit Ashlr MD, start it again and retry".to_string(),
        )));
    };
    let reply = || {
        text.split_once("\r\n\r\n")
            .and_then(|(_, body)| serde_json::from_str::<serde_json::Value>(body).ok())
    };
    match status {
        // A 200 says what the window did: `{"ok": false, "error": ...}` when
        // it could not open the file, timed out, or the editor was busy.
        200..=299 => match reply() {
            Some(v) if v["ok"].as_bool() == Some(false) => Ok(Err(Failure::Refused(
                v["error"]
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| GAVE_NO_REASON.to_string()),
            ))),
            _ => Ok(Ok(())),
        },
        // It used to stop at "IPC auth failed (stale ~/.mdopener/ipc-token)",
        // with no next step.
        401 => Err(AUTH_FAILED.to_string()),
        code @ 400..=499 => {
            // The app's error bodies are `{"error": "<reason>"}`.
            let reason = reply()
                .and_then(|v| v["error"].as_str().map(str::to_string))
                .unwrap_or_else(|| refused_without_reason(code));
            Ok(Err(Failure::Refused(reason)))
        }
        code => {
            let reason = reply()
                .and_then(|v| v["error"].as_str().map(str::to_string))
                .map(|e| format!(": {e}"))
                .unwrap_or_default();
            Ok(Err(Failure::Failed(format!(
                "Ashlr MD failed to handle the open (HTTP {code}){reason}. {SERVER_ERROR_NEXT}"
            ))))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    use crate::test_stub::Scratch;

    /// `<scratch>/.mdopener/<name>` written with `content` (the directory is
    /// created by [`Scratch::file`]'s parent mkdir).
    fn write(s: &Scratch, name: &str, content: &str) {
        s.file(&format!(".mdopener/{name}"), content);
    }

    /// A one-shot fake app: answers one request with `status`, and hands back
    /// what it received.
    fn fake_app(status: &str) -> (u16, std::thread::JoinHandle<String>) {
        fake_app_with(status, "{\"ok\":true}")
    }

    fn fake_app_with(status: &str, reply: &str) -> (u16, std::thread::JoinHandle<String>) {
        fake_app_after(status, reply, Duration::ZERO)
    }

    /// [`fake_app_with`] that waits `delay` after reading the request before
    /// answering, like the app waiting on its window.
    fn fake_app_after(
        status: &str,
        reply: &str,
        delay: Duration,
    ) -> (u16, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let status = status.to_string();
        let reply = reply.to_string();
        let handle = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            // Read until the declared body has arrived.
            loop {
                let n = s.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                let t = String::from_utf8_lossy(&buf).to_string();
                if let Some((head, body)) = t.split_once("\r\n\r\n") {
                    let len = head
                        .lines()
                        .find_map(|l| l.strip_prefix("Content-Length: "))
                        .and_then(|v| v.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if body.len() >= len {
                        break;
                    }
                }
            }
            std::thread::sleep(delay);
            let _ = s.write_all(
                format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\n\r\n{reply}",
                    reply.len()
                )
                .as_bytes(),
            );
            String::from_utf8_lossy(&buf).into_owned()
        });
        (port, handle)
    }

    #[test]
    fn posts_open_with_the_token_to_the_running_app() {
        let s = Scratch::new("ok");
        let (port, app) = fake_app("200 OK");
        write(&s, "ipc-port", &format!("{port}\n"));
        write(&s, "ipc-token", "tok123\n");
        open(&s.0, "/notes/a b.md", Some("edit")).unwrap();
        let req = app.join().unwrap();
        assert!(req.starts_with("POST /open "), "{req}");
        assert!(req.contains("Authorization: Bearer tok123\r\n"), "{req}");
        let body: serde_json::Value =
            serde_json::from_str(req.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(
            body,
            serde_json::json!({"path": "/notes/a b.md", "mode": "edit"})
        );
    }

    #[test]
    fn errors_when_the_app_is_absent_or_refuses() {
        let s = Scratch::new("err");
        let err = open(&s.0, "/a.md", None).unwrap_err();
        assert!(
            matches!(&err, Failure::Unreachable(m) if m.contains("not running")),
            "{err:?}"
        );

        // A port file that is not a number, and a port nothing listens on,
        // each say how to recover.
        write(&s, "ipc-port", "abc");
        let err = open(&s.0, "/a.md", None).unwrap_err();
        assert!(
            matches!(&err, Failure::Unreachable(m)
                if m.contains("does not hold a port number") && m.contains("start it again")),
            "{err:?}"
        );
        write(&s, "ipc-port", "1");
        let err = open(&s.0, "/a.md", None).unwrap_err();
        assert!(
            matches!(&err, Failure::Unreachable(m) if m.contains("no ~/.mdopener/ipc-token")
                && m.contains("restart Ashlr MD")),
            "{err:?}"
        );
        write(&s, "ipc-token", "t");
        let err = open(&s.0, "/a.md", None).unwrap_err();
        assert!(
            matches!(&err, Failure::Unreachable(m) if m.contains("start Ashlr MD again")),
            "{err:?}"
        );
        std::fs::remove_file(s.0.join(".mdopener/ipc-port")).unwrap();
        std::fs::remove_file(s.0.join(".mdopener/ipc-token")).unwrap();

        let (port, app) = fake_app("401 Unauthorized");
        write(&s, "ipc-port", &port.to_string());
        write(&s, "ipc-token", "stale");
        let err = open(&s.0, "/a.md", None).unwrap_err();
        assert!(
            matches!(&err, Failure::Unreachable(m) if m.contains("auth")),
            "{err:?}"
        );
        // It says what to do, not only that the token is stale.
        let Failure::Unreachable(msg) = &err else {
            unreachable!()
        };
        assert!(msg.contains("quit every Ashlr MD window"), "{msg}");
        assert!(msg.contains("start it again"), "{msg}");
        app.join().unwrap();

        write(&s, "ipc-token", "");
        let err = open(&s.0, "/a.md", None).unwrap_err();
        assert!(
            matches!(&err, Failure::Unreachable(m) if m.contains("empty")),
            "{err:?}"
        );
    }

    /// An empty token used to stop at "~/.mdopener/ipc-token is empty", with
    /// no next step; it now says the app is still starting and what to do,
    /// as `mdopener-mcp` does.
    #[test]
    fn an_empty_token_names_the_next_step() {
        let s = Scratch::new("empty-token");
        write(&s, "ipc-port", "1");
        write(&s, "ipc-token", " \n");
        let Err(Failure::Unreachable(msg)) = open(&s.0, "/a.md", None) else {
            panic!("expected an unreachable app");
        };
        assert!(msg.contains("ipc-token is empty"), "{msg}");
        assert!(
            msg.contains("Retry once it has finished launching"),
            "{msg}"
        );
        assert!(msg.contains("restart Ashlr MD"), "{msg}");
        assert!(!msg.ends_with('.'), "{msg}");
    }

    #[test]
    fn a_refusal_from_the_running_app_carries_its_reason() {
        // The app is up and said no: retrying through the URL scheme would
        // reach the same app, so the caller must not treat this as "not
        // running", and the reason must reach the user.
        let s = Scratch::new("refused");
        let (port, app) = fake_app_with(
            "400 Bad Request",
            r#"{"error":"Cannot open '/a.md': the file does not exist."}"#,
        );
        write(&s, "ipc-port", &port.to_string());
        write(&s, "ipc-token", "tok");
        let err = open(&s.0, "/a.md", None).unwrap_err();
        app.join().unwrap();
        assert_eq!(
            err,
            Failure::Refused("Cannot open '/a.md': the file does not exist.".to_string())
        );
    }

    #[test]
    fn a_window_that_could_not_open_the_file_is_a_refusal() {
        // `/open` waits on the window and answers 200 with ok:false when it
        // could not open the file; that is not an open.
        let s = Scratch::new("window-failed");
        let (port, app) = fake_app_with(
            "200 OK",
            r#"{"ok":false,"path":"/a.md","error":"Could not read /a.md: stream did not contain valid UTF-8"}"#,
        );
        write(&s, "ipc-port", &port.to_string());
        write(&s, "ipc-token", "tok");
        let err = open(&s.0, "/a.md", None).unwrap_err();
        app.join().unwrap();
        assert_eq!(
            err,
            Failure::Refused(
                "Could not read /a.md: stream did not contain valid UTF-8".to_string()
            )
        );
    }

    #[test]
    fn a_server_error_is_a_failure_not_an_unreachable_app() {
        // The app is up: a 5xx must not send the caller to the URL scheme,
        // which would reach the same app and could open the file twice.
        let s = Scratch::new("server-error");
        let (port, app) =
            fake_app_with("500 Internal Server Error", r#"{"error":"lock poisoned"}"#);
        write(&s, "ipc-port", &port.to_string());
        write(&s, "ipc-token", "tok");
        let err = open(&s.0, "/a.md", None).unwrap_err();
        app.join().unwrap();
        assert_eq!(
            err,
            Failure::Failed(format!(
                "Ashlr MD failed to handle the open (HTTP 500): lock poisoned. {SERVER_ERROR_NEXT}"
            ))
        );

        let (port, app) = fake_app_with("503 Service Unavailable", "");
        write(&s, "ipc-port", &port.to_string());
        let err = open(&s.0, "/a.md", None).unwrap_err();
        app.join().unwrap();
        assert_eq!(
            err,
            Failure::Failed(format!(
                "Ashlr MD failed to handle the open (HTTP 503). {SERVER_ERROR_NEXT}"
            ))
        );
        assert!(SERVER_ERROR_NEXT.contains("check its window"));
        assert!(SERVER_ERROR_NEXT.contains("start it again and run mdopen again"));
    }

    /// A refusal or an `ok: false` without a reason used to stop at "Ashlr
    /// MD refused the file (HTTP 404)" or "Ashlr MD could not open the
    /// file"; each now names what to do.
    #[test]
    fn a_refusal_without_a_reason_names_the_next_step() {
        let s = Scratch::new("bare-refusal");
        write(&s, "ipc-token", "tok");
        let (port, app) = fake_app_with("404 Not Found", "");
        write(&s, "ipc-port", &port.to_string());
        let err = open(&s.0, "/a.md", None).unwrap_err();
        app.join().unwrap();
        let Failure::Refused(msg) = err else {
            panic!("expected a refusal, got {err:?}");
        };
        assert!(
            msg.starts_with("Ashlr MD refused the file (HTTP 404) without saying why"),
            "{msg}"
        );
        assert!(msg.contains("different releases"), "{msg}");
        assert!(
            msg.contains("https://github.com/ashlrai/ashlr-md/releases"),
            "{msg}"
        );
        assert!(msg.ends_with("then run mdopen again"), "{msg}");

        let (port, app) = fake_app_with("200 OK", r#"{"ok":false}"#);
        write(&s, "ipc-port", &port.to_string());
        let err = open(&s.0, "/a.md", None).unwrap_err();
        app.join().unwrap();
        assert_eq!(err, Failure::Refused(GAVE_NO_REASON.to_string()));
        assert!(GAVE_NO_REASON.contains("check its window"));
    }

    /// The fake app reads the request and then never answers: it waits for
    /// mdopen to hang up. This used to answer 500 ms after `IO_TIMEOUT`, and
    /// under load mdopen could start its read late enough to get that answer
    /// in time (so the test failed); with no answer at all the only way out
    /// is the timeout, whatever the scheduling.
    #[test]
    fn no_answer_in_time_is_a_failure_naming_the_timeout() {
        let s = Scratch::new("timeout");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let app = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            // A bound on the wait, so a mdopen that never hung up fails the
            // test (below) instead of hanging it.
            s.set_read_timeout(Some(IO_TIMEOUT * 5)).unwrap();
            let mut chunk = [0u8; 4096];
            loop {
                match s.read(&mut chunk) {
                    Ok(0) => return true,
                    Ok(_) => {}
                    Err(_) => return false,
                }
            }
        });
        write(&s, "ipc-port", &port.to_string());
        write(&s, "ipc-token", "tok");
        let err = open(&s.0, "/a.md", None).unwrap_err();
        assert!(
            matches!(&err, Failure::Failed(m) if m.contains("did not answer within 6 s")),
            "{err:?}"
        );
        assert!(
            app.join().unwrap(),
            "mdopen did not hang up after the timeout"
        );
    }

    /// The answer was read to its end however long it was, so a peer that
    /// kept sending grew mdopen's memory without bound. Past 64 MiB it is a
    /// failure, saying so (not an open that went through).
    #[test]
    fn an_answer_past_the_cap_is_a_failure_not_read_whole() {
        let s = Scratch::new("huge");
        let huge = " ".repeat(MAX_REPLY_BYTES as usize + 1024);
        let (port, app) = fake_app_with("200 OK", &huge);
        drop(huge);
        write(&s, "ipc-port", &format!("{port}\n"));
        write(&s, "ipc-token", "tok\n");
        match open(&s.0, "/notes/a.md", None) {
            Err(Failure::Failed(why)) => assert!(why.contains("more than 64 MiB"), "{why}"),
            other => panic!("expected a failure, got {other:?}"),
        }
        let _ = app.join();
    }

    #[test]
    fn a_refused_connection_is_unreachable() {
        let s = Scratch::new("refused-conn");
        // Bind then drop, so nothing listens on the port.
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        write(&s, "ipc-port", &port.to_string());
        write(&s, "ipc-token", "tok");
        let err = open(&s.0, "/a.md", None).unwrap_err();
        assert!(
            matches!(&err, Failure::Unreachable(m) if m.contains("not reachable")),
            "{err:?}"
        );
    }

    #[test]
    fn waits_for_a_window_that_takes_most_of_the_round_trip() {
        // The app answers `/open` only after the window reports back (up to
        // its 4 s round-trip timeout). Hanging up sooner would report the app
        // as unreachable and reopen the file through the URL scheme.
        let s = Scratch::new("slow-window");
        let (port, app) = fake_app_after(
            "200 OK",
            r#"{"ok":true,"path":"/a.md"}"#,
            Duration::from_millis(3_600),
        );
        write(&s, "ipc-port", &port.to_string());
        write(&s, "ipc-token", "tok");
        let got = open(&s.0, "/a.md", None);
        app.join().unwrap();
        assert_eq!(got, Ok(()));
    }
}
