//! What a command-line binary says when output itself fails: a panic said
//! in one plain line, and a write to stdout that reports or forgives.
//!
//! Shared by `mdopen` and `mdopener-mcp` — each includes this file by
//! `#[path]`, as they do `launch.rs`. The messages carry the including
//! binary's own name (`CARGO_PKG_NAME`), so each still names itself as it
//! did when these were two copies kept identical by comments.

/// Whether the arguments ask for debug output (`--debug` before any `--`
/// end-of-flags marker).
pub(crate) fn has_debug_flag(args: &[String]) -> bool {
    let end = args.iter().position(|a| a == "--").unwrap_or(args.len());
    args[..end].iter().any(|a| a == "--debug")
}

/// Whether the default panic hook runs: true when `--debug` was passed or
/// `RUST_BACKTRACE` is set to anything other than `0`.
fn wants_default_hook(value: Option<&std::ffi::OsStr>, debug: bool) -> bool {
    debug || value.is_some_and(|v| v != "0")
}

/// One-line panic message printed when neither `--debug` nor `RUST_BACKTRACE`
/// is set: names what failed without Rust file/line internals or a stack trace,
/// and tells the user how to get one.
fn format_panic_line(bin: &str, msg: &str) -> String {
    format!(
        "{bin}: internal error: {msg}. Re-run with --debug (or RUST_BACKTRACE=1) for a stack trace."
    )
}

/// A panic said in one plain line by default, instead of the default
/// "thread 'main' panicked at ..., src/...:LINE:COL" (and its backtrace):
/// a crash message that names internals, not a next step.
/// `--debug` or `RUST_BACKTRACE=1` keeps the full report with location and
/// stack trace.
pub(crate) fn install_quiet_panic_hook(debug: bool) {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let env_bt = std::env::var_os("RUST_BACKTRACE");
        if wants_default_hook(env_bt.as_deref(), debug) {
            default(info);
            // When enabled via `--debug` without `RUST_BACKTRACE`, the default
            // hook prints the location but suppresses the stack trace; print it
            // explicitly so `--debug` always shows a stack trace.
            if debug && !env_bt.as_deref().is_some_and(|v| v != "0") {
                eprintln!(
                    "stack backtrace:\n{}",
                    std::backtrace::Backtrace::force_capture()
                );
            }
        } else {
            eprintln!(
                "{}",
                format_panic_line(env!("CARGO_PKG_NAME"), &panic_text(info.payload()))
            );
        }
    }));
}

/// The message a `panic!` carried (`panic!("boom")` → "boom"), or "panic"
/// for a non-string payload: no location, no backtrace.
fn panic_text(payload: &(dyn std::any::Any + Send + 'static)) -> String {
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
/// that closed early (`--help | head -1`) is not an error, so that exits 0
/// in silence, and any other failure (a full disk) is reported on stderr
/// with exit 1.
// Only the mdopen and mdopener-mcp binaries write to stdout; the app crate
// shares this module for the panic hook above.
#[allow(dead_code)]
pub(crate) fn print_stdout(text: &str) -> i32 {
    use std::io::Write as _;
    let mut out = std::io::stdout().lock();
    match out.write_all(text.as_bytes()).and_then(|()| out.flush()) {
        Ok(()) => 0,
        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => 0,
        Err(e) => {
            eprintln!(
                "{}: cannot write to stdout: {e}. Check free disk space or output redirection, then try again.",
                env!("CARGO_PKG_NAME")
            );
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A panic is said in one line carrying its own message, without the
    /// "thread 'main' panicked at …, src/…:LINE" location: the crash text
    /// named internals, not a next step.
    #[test]
    fn a_panic_reports_its_message_not_the_location() {
        let payload = std::panic::catch_unwind(|| panic!("a plain panic")).unwrap_err();
        assert_eq!(panic_text(&*payload), "a plain panic");
        let payload = std::panic::catch_unwind(|| panic!("{}", 42)).unwrap_err();
        assert_eq!(panic_text(&*payload), "42");
        let payload = std::panic::catch_unwind(|| std::panic::panic_any(7)).unwrap_err();
        assert_eq!(panic_text(&*payload), "panic");
    }

    /// No location and no backtrace by default; `--debug` or `RUST_BACKTRACE`
    /// other than `0` keeps the full report with stack trace.
    #[test]
    fn the_debug_and_backtrace_switches_enable_stack_traces() {
        assert!(!wants_default_hook(None, false));
        assert!(!wants_default_hook(Some(std::ffi::OsStr::new("0")), false));
        assert!(wants_default_hook(Some(std::ffi::OsStr::new("1")), false));
        assert!(wants_default_hook(
            Some(std::ffi::OsStr::new("full")),
            false
        ));
        assert!(wants_default_hook(None, true));
        assert!(wants_default_hook(Some(std::ffi::OsStr::new("0")), true));

        let line = format_panic_line("mdopen", "boom");
        assert_eq!(
            line,
            "mdopen: internal error: boom. Re-run with --debug (or RUST_BACKTRACE=1) for a stack trace."
        );
        assert!(!line.contains("panicked"));
    }

    #[test]
    fn has_debug_flag_only_matches_before_double_dash() {
        let s = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert!(!has_debug_flag(&s(&["notes.md"])));
        assert!(has_debug_flag(&s(&["--debug", "notes.md"])));
        assert!(has_debug_flag(&s(&["notes.md", "--debug"])));
        assert!(!has_debug_flag(&s(&["--", "--debug"])));
    }
}
