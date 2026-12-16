//! Plain-line process output for the CLI binaries (`mdopen`,
//! `mdopener-mcp`), shared through `#[path]`: a one-line panic report, the
//! panic payload's own words, and a stdout write that never panics.
//!
//! Not a module of the app: `lib.rs` does not declare it. `CARGO_PKG_NAME`
//! resolves in each including binary, so messages keep their `mdopen:` /
//! `mdopener-mcp:` prefix. Each binary used to carry its own copy in
//! `main.rs`.

/// A panic said in one plain line, instead of the default
/// "thread 'main' panicked at …, src/…:LINE:COL" (and its backtrace under
/// RUST_BACKTRACE): a crash message that names internals, not a next step.
/// `RUST_BACKTRACE=1` keeps the default hook — the Rust `--debug` switch —
/// so the full report with location and backtrace is still reachable.
pub fn install_quiet_panic_hook() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if std::env::var_os("RUST_BACKTRACE").is_some_and(|v| v != "0") {
            default(info);
        } else {
            eprintln!(
                "{}: internal error: {}",
                env!("CARGO_PKG_NAME"),
                panic_text(info.payload())
            );
        }
    }));
}

/// The message a `panic!` carried (`panic!("boom")` → "boom"), or "panic"
/// for a non-string payload: no location, no backtrace.
pub fn panic_text(payload: &(dyn std::any::Any + Send + 'static)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "panic".to_string()
    }
}

/// Write `text` to stdout and return the exit status. `print!` panicked
/// when stdout could not be written (exit 101 and a backtrace): a reader
/// that closed early (`mdopen --help | head -1`) is not an error, so that
/// exits 0 in silence, and any other failure (a full disk) is reported on
/// stderr with exit 1.
pub fn print_stdout(text: &str) -> i32 {
    use std::io::Write as _;
    let mut out = std::io::stdout().lock();
    match out.write_all(text.as_bytes()).and_then(|()| out.flush()) {
        Ok(()) => 0,
        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => 0,
        Err(e) => {
            eprintln!("{}: cannot write to stdout: {e}", env!("CARGO_PKG_NAME"));
            1
        }
    }
}
