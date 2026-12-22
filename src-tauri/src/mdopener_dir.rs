//! The `~/.mdopener` directory layout and the session-file naming shared by
//! the app and `mdopener-mcp` (which includes this file by `#[path]`, as it
//! does `review_store.rs`). Both processes read and write the same files —
//! the sessions in `~/.mdopener/sessions/<session_id>.json`, the IPC port and
//! token, the saved reviews — so the directory, the file names and the limits
//! are defined once here; the two copies used to be kept identical by
//! comments alone.

use std::path::PathBuf;

/// `~/.mdopener`, or `None` without a home directory.
// Read by mdopener-mcp's `main.rs` (`doctor --fix`); the other builds that
// include this file only ask for files inside it.
#[allow(dead_code)]
pub fn root() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".mdopener"))
}

/// `<home>/.mdopener/<name>`, or `None` without `home`.
pub fn file_in(home: Option<PathBuf>, name: &str) -> Option<PathBuf> {
    home.map(|h| h.join(".mdopener").join(name))
}

/// `~/.mdopener/ipc-port`: the port the app's IPC server wrote.
pub fn ipc_port_path() -> Option<PathBuf> {
    file_in(dirs::home_dir(), "ipc-port")
}

/// `~/.mdopener/ipc-token`: the bearer token for that port.
pub fn ipc_token_path() -> Option<PathBuf> {
    file_in(dirs::home_dir(), "ipc-token")
}

/// `~/.mdopener/sessions`: one JSON file per session id.
// Read by mdopener-mcp's conversation tools; the app includes this file for
// the IPC port/token and review paths.
#[allow(dead_code)]
pub fn sessions_dir() -> Option<PathBuf> {
    file_in(dirs::home_dir(), "sessions")
}

/// `~/.mdopener/reviews`: one JSON file per reviewed document.
pub fn reviews_dir() -> Option<PathBuf> {
    file_in(dirs::home_dir(), "reviews")
}

/// The session file's name without `.json`.
///
/// The mapping is injective: ASCII letters, digits, `-` and `_` are kept
/// (so ids that were already file-name safe keep their file), and every
/// other byte of the UTF-8 id is written as `%XX`. `%` itself is escaped, so
/// `a.b` (`a%2Eb.json`) and `a_b` (`a_b.json`) no longer share a file, and no
/// id, even an empty one, can produce a separator, `..` or a dotfile.
// Read by mdopener-mcp's session tools; the app never writes session files.
#[allow(dead_code)]
pub fn session_file_stem(session_id: &str) -> String {
    let mut safe = String::with_capacity(session_id.len());
    for b in session_id.bytes() {
        if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' {
            safe.push(b as char);
        } else {
            safe.push_str(&format!("%{b:02X}"));
        }
    }
    // An empty id would make the dotfile `.json`; `%` alone is a stem no
    // other id produces (its own `%` is written `%25`).
    if safe.is_empty() {
        safe.push('%');
    }
    safe
}

/// `session_id`'s session file name (`<stem>.json`, see
/// [`session_file_stem`]).
// Read by mdopener-mcp's session tools; the app never writes session files.
#[allow(dead_code)]
pub fn session_file_name(session_id: &str) -> String {
    format!("{}.json", session_file_stem(session_id))
}

/// The stem earlier builds of both the app and mdopener-mcp used: every
/// character other than an alphanumeric, `-` or `_` became `_`, so `a.b` and
/// `a_b` shared `a_b.json`.
// mdopener-mcp reads history under the legacy name; the app never does.
#[allow(dead_code)]
fn legacy_session_file_stem(session_id: &str) -> String {
    session_id
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// The legacy session file name (`<legacy stem>.json`). Only read, as a
/// fallback for history saved before the injective mapping.
// mdopener-mcp reads history under the legacy name; the app never does.
#[allow(dead_code)]
pub fn legacy_session_file_name(session_id: &str) -> String {
    format!("{}.json", legacy_session_file_stem(session_id))
}

/// Messages kept per session in memory and on disk.
// mdopener-mcp's session tools cap with it; the app never writes sessions.
#[allow(dead_code)]
pub const MAX_MESSAGES_PER_SESSION: usize = 200;

/// Largest session file any reader accepts and any writer writes: the 16 MiB
/// a document may be (`MAX_DOCUMENT_BYTES` in `doc_read.rs` and in
/// `mdopener-mcp`). A session file was read whole however large it was, so
/// writers drop the oldest messages to stay under it.
// mdopener-mcp's session tools read and write to it; the app never does.
#[allow(dead_code)]
pub const MAX_SESSION_FILE_BYTES: u64 = 16 * 1024 * 1024;

/// `raw` with a leading `~` (alone, or followed by `/`, or `\` on Windows)
/// replaced by the home directory, as a shell would have done. Agents and
/// install layouts write `~/…` as freely as people do, and no shell expands
/// it inside a JSON argument or a stored string. `~user` and a `~` later in
/// the path are kept as given, and so is everything when there is no home
/// directory.
///
/// The expansion itself is [`crate::expand_home::expand_home_in`], shared
/// with `mdopen` (which has no `dirs` dependency and passes the home it
/// found itself).
pub fn expand_home(raw: &str) -> std::borrow::Cow<'_, str> {
    match crate::expand_home::expand_home_in(raw, dirs::home_dir().as_deref()) {
        Some(full) => std::borrow::Cow::Owned(full.to_string_lossy().into_owned()),
        None => std::borrow::Cow::Borrowed(raw),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_injective_stem_never_shares_a_file() {
        assert_eq!(session_file_name("a.b"), "a%2Eb.json");
        assert_eq!(session_file_name("a_b"), "a_b.json");
        // `%` itself is escaped, separators and dots cannot leave the dir.
        assert_eq!(session_file_stem("../x"), "%2E%2E%2Fx");
        assert_eq!(session_file_stem("100%"), "100%25");
    }

    #[test]
    fn the_legacy_name_is_the_underscored_mapping() {
        assert_eq!(legacy_session_file_name("a.b"), "a_b.json");
        assert_eq!(legacy_session_file_name("a_b"), "a_b.json");
        assert_eq!(legacy_session_file_name("Plan"), "Plan.json");
    }

    #[test]
    fn tilde_expands_only_at_the_start_and_only_for_own_home() {
        assert_eq!(&*expand_home("~user/x"), "~user/x");
        assert_eq!(&*expand_home("a~b"), "a~b");
        if let Some(home) = dirs::home_dir() {
            assert_eq!(
                &*expand_home("~/notes/plan.md"),
                home.join("notes")
                    .join("plan.md")
                    .to_string_lossy()
                    .as_ref()
            );
            assert_eq!(&*expand_home("~"), home.to_string_lossy().as_ref());
        }
    }

    /// Every file lives under `<home>/.mdopener`; no home means no path.
    #[test]
    fn files_live_under_the_dot_mdopener_of_the_home() {
        let home = PathBuf::from("/home/me");
        assert_eq!(
            file_in(Some(home.clone()), "ipc-token"),
            Some(home.join(".mdopener").join("ipc-token"))
        );
        assert_eq!(file_in(None, "ipc-token"), None);
    }

    /// Ids outside ASCII are escaped byte by byte (UTF-8), so they stay one
    /// safe file name and different ids never collide; the empty id is still
    /// a name that is not a dotfile.
    #[test]
    fn non_ascii_and_empty_session_ids_stay_safe_file_names() {
        assert_eq!(session_file_stem("café"), "caf%C3%A9");
        assert_ne!(session_file_stem("é"), session_file_stem("e"));
        assert_eq!(session_file_stem("a b"), "a%20b");
        assert_eq!(session_file_name(""), "%.json");
        assert!(!session_file_name("").starts_with('.'));
        assert_eq!(legacy_session_file_name("é"), "é.json");
    }
}
