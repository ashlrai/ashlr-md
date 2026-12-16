//! What a command-line binary says when output itself fails: a panic said
//! in one plain line, and a write to stdout that reports or forgives.
//!
//! Shared by `mdopen` and `mdopener-mcp` — each includes this file by
//! `#[path]`, as they do `launch.rs`. The messages carry the including
//! binary's own name (`CARGO_PKG_NAME`), so each still names itself as it
//! did when these were two copies kept identical by comments.

/// Whether the default panic hook runs: true under `RUST_BACKTRACE` set to
/// anything but `0` — the Rust `--debug` switch for the full report with
/// location and backtrace.
fn wants_default_hook(value: Option<&std::ffi::OsStr>) -> bool {
    value.is_some_and(|v| v != "0")
}

/// A panic said in one plain line, instead of the default
/// "thread 'main' panicked at …, src/…:LINE:COL" (and its backtrace under
/// RUST_BACKTRACE): a crash message that names internals, not a next step.
/// `RUST_BACKTRACE=1` keeps the default hook — the Rust `--debug` switch —
/// so the full report with location and backtrace is still reachable.
pub(crate) fn install_quiet_panic_hook() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if wants_default_hook(std::env::var_os("RUST_BACKTRACE").as_deref()) {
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
pub(crate) fn print_stdout(text: &str) -> i32 {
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

    /// No location and no backtrace by default; `RUST_BACKTRACE` other than
    /// `0` keeps the full default report — the Rust `--debug` switch.
    #[test]
    fn the_backtrace_switch_is_the_debug_switch() {
        assert!(!wants_default_hook(None));
        assert!(!wants_default_hook(Some(std::ffi::OsStr::new("0"))));
        assert!(wants_default_hook(Some(std::ffi::OsStr::new("1"))));
        assert!(wants_default_hook(Some(std::ffi::OsStr::new("full"))));
    }
}
