//! os_hint.rs — the fix for an OS error code, on the surfaces that show the
//! backend's raw strings.
//!
//! `src/lib/errorText.ts` turns `Could not read /n/a.md: Permission denied
//! (os error 13)` into a plain reason plus the next step for toasts and
//! status lines. The same fixes land here for the surfaces that keep the
//! OS's own words — `mdopen`'s stderr, the MCP server's tool errors, the
//! app's agent-facing replies — because callers there may still test the
//! original text (`isMissingFileError`, `app_auth_failed`, `app_refused`)
//! and rewriting it would break the test. [`with_fix`] therefore appends
//! the fix and leaves the message itself alone.
//!
//! Shared with `mdopen` and `mdopener-mcp` by `#[path]` include; each
//! binary picks the part it needs, so items unused in one are `pub(crate)`.

/// The fix for OS error `code`, as a sentence: the numbers mean different
/// things on Windows (5 is "access denied" there, an I/O error elsewhere),
/// so the table is per platform — `mac`/`windows` as `cfg!` reports them.
/// Only 2 is the same everywhere. `None` when the code has no known fix,
/// matching `errorText.ts`'s `plainOsError`.
#[allow(dead_code)]
pub(crate) fn fix(code: i64, mac: bool, windows: bool) -> Option<&'static str> {
    if code == 2 {
        return Some("Check where it is now (it may have been moved, renamed or deleted), then try again.");
    }
    if windows {
        if code == 3 {
            return Some("Check where it is now (it may have been moved, renamed or deleted), then try again.");
        }
        if code == 5 {
            return Some("Clear Read-only or grant yourself access in the file's Properties, then try again.");
        }
        if code == 4 {
            return Some("Quit other apps or close some documents, then try again.");
        }
        if code == 19 {
            return Some("Save to another folder instead.");
        }
        if code == 123 {
            return Some("Rename it without \\ / : * ? \" < > |, then try again.");
        }
        if code == 206 {
            return Some("Shorten the name or move the file closer to the top of the drive, then try again.");
        }
        if code == 32 || code == 33 {
            return Some("Close the file in the other app, then try again.");
        }
        if code == 39 || code == 112 {
            return Some("Free some space, then try again.");
        }
        return None;
    }
    // macOS answers EPERM for a folder its privacy settings keep the app out of.
    if code == 1 {
        return Some(if mac {
            "Allow Ashlr MD in System Settings > Privacy & Security > Files and Folders, then try again."
        } else {
            "Give yourself access (in a terminal: `chmod u+rw` and the file's path), then try again."
        });
    }
    if code == 13 {
        return Some("Give yourself access (in a terminal: `chmod u+rw` and the file's path), then try again.");
    }
    if code == 5 {
        return Some("Reconnect the drive, or copy the file to your Desktop, then try again.");
    }
    if code == 20 {
        return Some("Check the path for a typo or a file where a folder should be, then try again.");
    }
    if code == 21 {
        return Some("Choose a file inside it.");
    }
    if code == 24 || code == 23 {
        return Some("Quit other apps or close some documents, then try again.");
    }
    if code == if mac { 63 } else { 36 } {
        return Some("Shorten the name or move the file closer to the top of the drive, then try again.");
    }
    if code == if mac { 69 } else { 122 } {
        return Some("Delete something you no longer need, or save to another drive.");
    }
    if code == 28 {
        return Some("Free some space, then try again.");
    }
    if code == 30 {
        return Some("Save to another folder instead.");
    }
    None
}

/// The fix for `err`'s raw OS code, for a caller still holding the
/// `io::Error` — error *strings* go through [`with_fix`]. `None` for an
/// error that did not come from the OS (`raw_os_error` is `None` for the
/// hand-made messages `doc_read` and the vault guards produce, which is
/// how they keep their own wording).
#[allow(dead_code)]
pub(crate) fn fix_for_error(err: &std::io::Error, mac: bool, windows: bool) -> Option<&'static str> {
    err.raw_os_error().and_then(|code| fix(code as i64, mac, windows))
}

/// The `N` in " (os error N)", which `io::Error::Display` ends with.
#[allow(dead_code)]
fn os_code_in(msg: &str) -> Option<i64> {
    let idx = msg.rfind("(os error ")?;
    msg[idx + "(os error ".len()..]
        .trim_end_matches(')')
        .trim()
        .parse()
        .ok()
}

/// `msg`, or `msg` with the fix for its "(os error N)" appended as a new
/// sentence. The original text is kept byte for byte so nothing that tests
/// it (`isMissingFileError`, `app_auth_failed`, the HTTP-4xx/5xx guards)
/// sees a change.
#[allow(dead_code)]
pub(crate) fn with_fix(msg: &str) -> String {
    match os_code_in(msg)
        .and_then(|code| fix(code, cfg!(target_os = "macos"), cfg!(windows)))
    {
        Some(f) => format!("{}. {f}", msg.trim_end_matches(['.', ' '])),
        None => msg.to_string(),
    }
}

/// `text` as one POSIX-shell word (single-quoted, embedded apostrophes
/// escaped), for a command a message tells the user to run: it can be pasted
/// as it is even when a path in it holds spaces or quotes.
// `mdopen` prints no such command.
#[allow(dead_code)]
pub(crate) fn posix_single_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fix_covers_error_text_table() {
        // Every code `plainOsError` maps, posix side.
        for code in [1, 2, 5, 13, 20, 21, 23, 24, 28, 30, 36, 122] {
            assert!(fix(code, false, false).is_some(), "posix {code} unmapped");
        }
        for code in [1, 2, 5, 13, 20, 21, 23, 24, 28, 30, 63, 69] {
            assert!(fix(code, true, false).is_some(), "mac {code} unmapped");
        }
        for code in [2, 3, 4, 5, 19, 32, 33, 39, 112, 123, 206] {
            assert!(fix(code, false, true).is_some(), "win {code} unmapped");
        }
        assert!(fix(99, false, false).is_none());
    }

    #[test]
    fn fix_is_platform_specific() {
        // EPERM is macOS privacy on a Mac, a chmod elsewhere.
        assert!(fix(1, true, false).unwrap().contains("Privacy & Security"));
        assert!(fix(1, false, false).unwrap().contains("chmod"));
        // 5 is an I/O error on posix, "access denied" on Windows.
        assert!(fix(5, false, false).unwrap().contains("Reconnect the drive"));
        assert!(fix(5, false, true).unwrap().contains("Properties"));
        // ENAMETOOLONG differs mac/Linux.
        assert!(fix(63, true, false).is_some());
        assert!(fix(36, false, false).is_some());
        assert!(fix(36, true, false).is_none());
    }

    #[test]
    fn with_fix_appends_and_keeps_original() {
        let msg = "Could not read /n/a.md: No such file or directory (os error 2)";
        let out = with_fix(msg);
        assert!(out.starts_with(msg), "original text must stay: {out}");
        assert!(out.contains("Check where it is now"), "fix missing: {out}");
        // A message without a known code, or without a code at all, is left alone.
        assert_eq!(with_fix("plain failure"), "plain failure");
        assert_eq!(with_fix("odd (os error 9999)"), "odd (os error 9999)");
    }

    #[test]
    fn fix_for_error_reads_raw_code() {
        use std::io::ErrorKind;
        let err = std::io::Error::from_raw_os_error(28);
        assert!(fix_for_error(&err, false, false).unwrap().contains("Free some space"));
        // A hand-made error has no code and keeps its own wording.
        let handmade = std::io::Error::new(ErrorKind::InvalidData, "is private");
        assert!(fix_for_error(&handmade, false, false).is_none());
    }

    /// A command the message tells the user to run is pasted as it is: the
    /// quoted word survives a shell whatever the path holds.
    #[cfg(unix)]
    #[test]
    fn a_quoted_path_reaches_the_shell_as_one_word() {
        for path in [
            "/plain/a.md",
            "/with space/it's here.md",
            "''",
            "$HOME/`id`; rm -rf x",
            "",
        ] {
            let out = std::process::Command::new("/bin/sh")
                .args(["-c", &format!("printf %s {}", posix_single_quote(path))])
                .output()
                .unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout), path);
        }
    }

    /// The fix is a new sentence after the original text; only the code at
    /// the very end of the message counts (the last one wins), and a message
    /// without a readable code is returned unchanged.
    #[test]
    fn with_fix_reads_the_last_code_only() {
        let here = |code: i64| fix(code, cfg!(target_os = "macos"), cfg!(windows));
        let Some(fix2) = here(2) else { return };
        assert_eq!(
            with_fix("gone (os error 2)"),
            format!("gone (os error 2). {fix2}")
        );
        // The last code wins over an earlier one quoted in the text.
        let msg = "retry after (os error 99): gone (os error 2)";
        assert_eq!(with_fix(msg), format!("{msg}. {fix2}"));
        assert_eq!(with_fix("(os error x)"), "(os error x)");
        assert_eq!(with_fix(""), "");
    }
}
