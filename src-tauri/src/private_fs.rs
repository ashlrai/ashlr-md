//! Owner-only directories and files, shared by the app and `mdopener-mcp`
//! (which includes this file by `#[path]`, as it does `review_store.rs`).
//! The directories under `~/.mdopener` are `0700` and the files in them —
//! session logs, saved reviews, the IPC port and token — `0600` on Unix: a
//! session holds the agent's actions and the human's verdicts, and the token
//! opens the app's IPC to them, so no other local user may read them.

use std::path::Path;

/// Which step of [`create_private_dir`] failed: making the directory, or
/// tightening it to the owner. Kept distinct so each caller reports a
/// failure in its own words for the step that actually failed.
#[derive(Debug)]
pub enum PrivateDirError {
    Create(std::io::Error),
    Permissions(std::io::Error),
}

impl PrivateDirError {
    /// The failing step's error, for callers that report one message.
    pub fn into_io(self) -> std::io::Error {
        match self {
            Self::Create(e) | Self::Permissions(e) => e,
        }
    }
}

impl std::error::Error for PrivateDirError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(match self {
            Self::Create(e) | Self::Permissions(e) => e,
        })
    }
}

impl std::fmt::Display for PrivateDirError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Create(e) => write!(f, "cannot create the directory: {e}"),
            Self::Permissions(e) => write!(f, "cannot make the directory private: {e}"),
        }
    }
}

/// `dir` and its parents exist and `dir` is owner-only (`0700` on Unix). The
/// mode is set in the same operation that creates the chain — no
/// world-readable window between create and chmod — and an existing `dir` is
/// tightened too: earlier builds left `~/.mdopener` directories `0755`, which
/// keeps every file in them readable by other users.
pub fn create_private_dir(dir: &Path) -> Result<(), PrivateDirError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .map_err(PrivateDirError::Create)?;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .map_err(PrivateDirError::Permissions)?;
    }
    #[cfg(not(unix))]
    {
        std::fs::create_dir_all(dir).map_err(PrivateDirError::Create)?;
    }
    Ok(())
}

/// Options for an owner-only file (`0600` on Unix, set in the same syscall
/// that creates it — no world-readable window between write and chmod).
fn private_options() -> std::fs::OpenOptions {
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    opts
}

/// Write `bytes` to `path` (created or truncated), owner-only from the
/// moment it is created.
pub fn write_private_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    private_options()
        .create(true)
        .truncate(true)
        .open(path)?
        .write_all(bytes)
}

/// [`write_private_file`] that fails when `path` already exists — for a
/// fresh sibling temp file a rename then puts in place.
pub fn create_private_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    private_options()
        .create_new(true)
        .open(path)?
        .write_all(bytes)
}

/// `dir`'s `.lock` file, open (created if needed) for the caller to
/// `.lock()` while it reads and rewrites a file in `dir`, so the app and
/// mdopener-mcp — which take the same lock — never write a stale copy over
/// each other's appends.
// mdopener-mcp locks the sessions dir it owns; the app never writes sessions.
#[allow(dead_code)]
pub fn open_lock_file(dir: &Path) -> std::io::Result<std::fs::File> {
    std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(".lock"))
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::test_stub::Scratch;

    #[cfg(unix)]
    #[test]
    fn dirs_and_files_are_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let s = Scratch::new("modes");
        let dir = s.0.join("sessions");
        create_private_dir(&dir).unwrap();
        assert_eq!(dir.metadata().unwrap().permissions().mode() & 0o777, 0o700);
        let f = dir.join("s1.json");
        write_private_file(&f, b"{}").unwrap();
        assert_eq!(f.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        // Truncate-and-rewrite keeps the file; create_new refuses it.
        write_private_file(&f, b"[]").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"[]");
        assert!(create_private_file(&f, b"{}").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn an_existing_open_directory_is_tightened() {
        use std::os::unix::fs::PermissionsExt;
        let s = Scratch::new("tighten");
        let dir = s.0.join("reviews");
        std::fs::create_dir(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        create_private_dir(&dir).unwrap();
        assert_eq!(dir.metadata().unwrap().permissions().mode() & 0o777, 0o700);
    }

    #[test]
    fn the_lock_file_opens_for_locking() {
        let s = Scratch::new("lock");
        let lock = open_lock_file(&s.0).unwrap();
        lock.lock().unwrap();
        assert!(s.0.join(".lock").exists());
    }

    /// A failure says which step failed, so a caller can report it in its own
    /// words: a path under a regular file cannot be created.
    #[test]
    fn a_directory_that_cannot_be_made_reports_the_create_step() {
        let s = Scratch::new("create-fails");
        let file = s.0.join("plain");
        std::fs::write(&file, "x").unwrap();
        let err = create_private_dir(&file.join("sub")).unwrap_err();
        assert!(matches!(err, PrivateDirError::Create(_)), "{err:?}");
        assert!(err.to_string().starts_with("cannot create the directory: "));
        assert!(std::error::Error::source(&err).is_some());
        assert!(!file.join("sub").exists());
        assert!(
            PrivateDirError::Permissions(std::io::Error::other("denied"))
                .to_string()
                .starts_with("cannot make the directory private: denied")
        );
    }

    /// A rewrite replaces the content whole: a shorter token leaves no tail
    /// of the old one.
    #[test]
    fn a_rewrite_shorter_than_the_old_content_leaves_no_tail() {
        let s = Scratch::new("truncate");
        let f = s.0.join("token");
        write_private_file(&f, b"long-old-token-value").unwrap();
        write_private_file(&f, b"new").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"new");
    }
}
