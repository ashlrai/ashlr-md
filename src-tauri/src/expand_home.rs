//! A leading `~` expanded against a home directory.
//!
//! Shared by `mdopener_dir` (its `expand_home`, used by the app and
//! `mdopener-mcp`) and `mdopen` (its `resolve_file_in`), which include this
//! file by `#[path]`; each used to parse the `~` itself. It must only use
//! `std`, and it takes the home directory as an argument so `mdopen` (which
//! has no `dirs` dependency) can share it.

use std::path::{Path, PathBuf};

/// `raw` with a leading `~` (alone, or followed by `/`, or `\` on Windows)
/// resolved against `home`, as a shell would have expanded it. `None` when
/// `raw` does not start that way (`~user` and a `~` later in the path are
/// kept as given) or when `home` is `None`.
pub fn expand_home_in(raw: &str, home: Option<&Path>) -> Option<PathBuf> {
    let rest = match raw.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => rest,
        #[cfg(windows)]
        Some(rest) if rest.starts_with('\\') => rest,
        _ => return None,
    };
    let rest = rest.trim_start_matches(['/', '\\']);
    let home = home?;
    Some(if rest.is_empty() {
        home.to_path_buf()
    } else {
        home.join(rest)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tilde_expands_only_at_the_start_and_only_for_own_home() {
        let home = Path::new("/home/me");
        assert_eq!(
            expand_home_in("~/notes/a.md", Some(home)),
            Some(home.join("notes/a.md"))
        );
        assert_eq!(expand_home_in("~", Some(home)), Some(home.to_path_buf()));
        for kept in ["~user/a.md", "a/~/b.md", "notes.md", "/abs/a.md", "~a.md"] {
            assert_eq!(expand_home_in(kept, Some(home)), None, "{kept}");
        }
        assert_eq!(expand_home_in("~/a.md", None), None);
    }
}
