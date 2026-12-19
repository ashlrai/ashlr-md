//! Reading documents from disk: only the file a path check saw.
//!
//! A check (the app's `ipc::checked_agent_document`, mdopener-mcp's
//! `checked_document`) resolves a path and judges the canonical name, and the
//! read opens the path again afterwards. A final or intermediate component
//! swapped for a symlink in between would be followed (`notes.md` re-pointed
//! at `~/.ssh/id_rsa`, or the folder above it at another folder), so on Unix
//! the read refuses a link in the last component (`O_NOFOLLOW`) and any file
//! whose device and inode differ from the ones the check saw.
//!
//! Both processes share this file — the app declares it (`mod doc_read`),
//! mdopener-mcp includes it by `#[path]` — so a document check and the read
//! that follows it are one implementation; the two used to be copies kept
//! identical by comments alone. Reads for the human
//! ([`read_document_following`]) follow links but share the cap and the
//! regular-file-only, non-blocking open.

use std::io::Read as _;
use std::path::Path;

/// Largest document read from disk, for an agent or for the window: the
/// 16 MiB the IPC server accepts in one request, and what mdopener-mcp reads.
pub const MAX_DOCUMENT_BYTES: u64 = 16 * 1024 * 1024;

/// Which file a path named when it was checked: device and inode on Unix.
/// Elsewhere it carries nothing and every file matches.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileIdentity {
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
}

impl FileIdentity {
    pub fn of(meta: &std::fs::Metadata) -> Self {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt as _;
            FileIdentity {
                dev: meta.dev(),
                ino: meta.ino(),
            }
        }
        #[cfg(not(unix))]
        {
            let _ = meta;
            FileIdentity {}
        }
    }
}

/// Metadata of a canonical path as a check judges it: on Unix without
/// following a link (the canonical path names none, so one there now was put
/// in place since it was resolved), elsewhere as before.
pub(crate) fn checked_metadata(path: &Path) -> std::io::Result<std::fs::Metadata> {
    #[cfg(unix)]
    {
        std::fs::symlink_metadata(path)
    }
    #[cfg(not(unix))]
    {
        std::fs::metadata(path)
    }
}

// The refusals both processes word the same, so the window and an agent read
// the same reason. (Each used to carry its own copy, and they differed by a
// word: "not a regular file" vs "it is not a regular file".)
pub(crate) const SWAPPED_FOR_LINK: &str =
    "it is a symbolic link (it was replaced by one after it was checked)";
pub(crate) const CHANGED: &str = "it changed after it was checked (a link or another file took its place), \
                     so it was not read";
pub(crate) const NOT_REGULAR: &str = "it is not a regular file";

/// The read failure `said` as the window shows a failed read: the three refusals above say what
/// happened but not what to do, so they gain the next step (the agent-facing
/// text stays as it was, since tests and tools match it). Any other error is
/// shown as it is.
#[allow(dead_code)] // the app shows it; mdopener-mcp includes this file too
pub(crate) fn with_read_fix(said: &str) -> String {
    let fix = match said {
        NOT_REGULAR => "Open a Markdown file, not a folder, pipe or device",
        SWAPPED_FOR_LINK | CHANGED => {
            "Open it again; if it keeps happening, run `ls -l` on its path to see what took its place"
        }
        _ => return said.to_string(),
    };
    format!("{said}. {fix}")
}

/// The refusal for a path that is not a regular file (a FIFO, a device, a
/// socket, a directory): [`NOT_REGULAR`] as `InvalidInput`.
pub(crate) fn not_regular() -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidInput, NOT_REGULAR)
}

/// A canonical document path that passed an agent path check, with the
/// identity of the file it named then (`None` when it did not exist). Read it
/// with [`CheckedDocument::read`] or [`CheckedDocument::read_capped`], never
/// by reopening `path` some other way.
#[derive(Clone, Debug)]
pub struct CheckedDocument {
    /// The canonical path.
    pub path: String,
    pub(crate) identity: Option<FileIdentity>,
}

impl CheckedDocument {
    /// The document's text, refused unless it is the file the check saw, a
    /// regular file, and at most [`MAX_DOCUMENT_BYTES`] (before reading, and
    /// if it grows while read).
    // Read by mdopener-mcp's document tools; the app reads with a caller's
    // cap ([`Self::read_capped`]).
    #[allow(dead_code)]
    pub fn read(&self) -> std::io::Result<String> {
        self.read_capped(MAX_DOCUMENT_BYTES)
    }

    /// [`read`] with a caller's byte cap.
    pub(crate) fn read_capped(&self, max: u64) -> std::io::Result<String> {
        read_document_at(Path::new(&self.path), self.identity, max)
    }
}

/// Open `path` for reading without blocking on a FIFO (`O_NONBLOCK`, which
/// does nothing to reads of a regular file) and, with `no_follow`, without
/// following a link in its last component (`O_NOFOLLOW`). Elsewhere a plain
/// open.
pub(crate) fn open_for_read(path: &Path, no_follow: bool) -> std::io::Result<std::fs::File> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        let mut flags = libc::O_NONBLOCK;
        if no_follow {
            flags |= libc::O_NOFOLLOW;
        }
        std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(flags)
            .open(path)
            .map_err(|e| {
                // ELOOP on Linux and macOS, EMLINK on FreeBSD.
                let link = matches!(e.raw_os_error(), Some(libc::ELOOP) | Some(libc::EMLINK));
                if no_follow && link {
                    std::io::Error::new(std::io::ErrorKind::InvalidInput, SWAPPED_FOR_LINK)
                } else {
                    e
                }
            })
    }
    #[cfg(not(unix))]
    {
        let _ = no_follow;
        std::fs::File::open(path)
    }
}

/// Why a document over the read cap was not read, and the fix: split it.
/// The second sentence stays out of the "files not read" notes, which keep
/// only the first (see `unread` reason truncation in the app's search).
fn too_large(len: u64, max: u64) -> String {
    format!(
        "it is {:.1} MiB, more than the {} MiB a document may be. \
         Split it into smaller files, then try again.",
        len as f64 / (1024.0 * 1024.0),
        max / (1024 * 1024)
    )
}

/// Why a document that is not UTF-8 text was not read. `read_to_string` said
/// only "stream did not contain valid UTF-8", which named neither where the
/// problem was nor what to do, so a Latin-1 or UTF-16 file (as some Windows
/// editors save) looked like a fault in the app.
fn not_utf8(bytes: &[u8], valid_up_to: usize) -> String {
    let what = if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        "it is UTF-16 text, not UTF-8".to_string()
    } else {
        let line = bytes[..valid_up_to].iter().filter(|&&b| b == b'\n').count() + 1;
        format!(
            "it is not UTF-8 text (byte {} is not valid UTF-8, on line {line})",
            valid_up_to + 1
        )
    };
    format!(
        "{what}. Ashlr MD reads documents as UTF-8: convert the file to UTF-8 (for \
         example `iconv -f WINDOWS-1252 -t UTF-8`, or save it as UTF-8 in its \
         editor), then try again."
    )
}

/// Read the already opened `file` (whose metadata is `meta`) as UTF-8 text of
/// at most `max` bytes.
fn read_open_file(
    file: std::fs::File,
    meta: &std::fs::Metadata,
    max: u64,
) -> std::io::Result<String> {
    if !meta.is_file() {
        return Err(not_regular());
    }
    if meta.len() > max {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            too_large(meta.len(), max),
        ));
    }
    let mut bytes = Vec::new();
    file.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            too_large(bytes.len() as u64, max),
        ));
    }
    String::from_utf8(bytes).map_err(|e| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            not_utf8(e.as_bytes(), e.utf8_error().valid_up_to()),
        )
    })
}

/// The document at `path`, refusing the file unless it is the `expected` one
/// (the file a check saw, when given), a regular file, and at most `max`
/// bytes. The check and this read each resolve the path, so between them a
/// final or intermediate component swapped for a symlink would otherwise be
/// followed: `notes.md` re-pointed at `~/.ssh/id_rsa`, or the folder above it
/// at another folder.
fn read_document_at(
    path: &Path,
    expected: Option<FileIdentity>,
    max: u64,
) -> std::io::Result<String> {
    let before = checked_metadata(path)?;
    if before.file_type().is_symlink() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            SWAPPED_FOR_LINK,
        ));
    }
    if !before.is_file() {
        return Err(not_regular());
    }
    let seen = FileIdentity::of(&before);
    if expected.is_some_and(|e| e != seen) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            CHANGED,
        ));
    }
    let file = open_for_read(path, true)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(not_regular());
    }
    if FileIdentity::of(&meta) != seen {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            CHANGED,
        ));
    }
    read_open_file(file, &meta, max)
}

/// [`read_document_at`] for a document, refusing one larger than
/// [`MAX_DOCUMENT_BYTES`]. `path` is a canonical path (every caller resolves
/// it first), so on Unix a symlink in its last component is refused rather
/// than followed.
// Read by mdopener-mcp (`tool_edit_document`'s read of the on-disk file); the
// app reads either a checked document or one it follows links to.
#[allow(dead_code)]
pub fn read_document_file(path: impl AsRef<Path>) -> std::io::Result<String> {
    read_document_at(path.as_ref(), None, MAX_DOCUMENT_BYTES)
}

/// Read the document the human named (`read_markdown_file`, the search
/// panel), following links as opening a file does: regular files only, at
/// most `max` bytes. The type is checked before opening, and the open does
/// not block on a FIFO (`O_NONBLOCK` on Unix) and is judged again by the
/// handle, so a FIFO named `x.md` (or swapped in) cannot hang the IPC worker
/// thread, and `x.md -> /dev/zero` cannot be read until memory runs out.
// Called by the app (search panel, document open, embed index); mdopener-mcp
// reads only through a check.
#[allow(dead_code)]
pub(crate) fn read_document_following(path: &Path, max: u64) -> Result<String, String> {
    let before = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if !before.is_file() {
        return Err(NOT_REGULAR.into());
    }
    let file = open_for_read(path, false).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    read_open_file(file, &meta, max).map_err(|e| e.to_string())
}

/// The bytes of the regular file `path` names (following links), at most
/// `max` of them: [`read_document_following`] for a file that is not text
/// (an embedded image). `Ok(None)` when it is larger than `max`.
// Called by the app for `![[image]]` embeds; mdopener-mcp reads text only.
#[allow(dead_code)]
pub(crate) fn read_bytes_following(path: &Path, max: u64) -> Result<Option<Vec<u8>>, String> {
    let before = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if !before.is_file() {
        return Err(NOT_REGULAR.into());
    }
    let file = open_for_read(path, false).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err(NOT_REGULAR.into());
    }
    if meta.len() > max {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    file.take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    Ok((bytes.len() as u64 <= max).then_some(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn checked(path: &Path) -> CheckedDocument {
        let canon = std::fs::canonicalize(path).unwrap();
        let identity = Some(FileIdentity::of(&checked_metadata(&canon).unwrap()));
        CheckedDocument {
            path: canon.to_string_lossy().into_owned(),
            identity,
        }
    }

    /// A scratch directory per test, removed on drop (tests run in
    /// parallel).
    use crate::test_stub::Scratch;

    /// A checked document reads back exactly what was written, byte order
    /// mark included: the Markdown scanners drop it, not the read.
    #[test]
    fn a_checked_document_reads_what_was_checked() {
        let s = Scratch::new("read");
        let file = s.0.join("doc.md");
        std::fs::write(&file, "\u{FEFF}# Title\nbody").unwrap();
        let doc = checked(&file);
        assert_eq!(doc.read().unwrap(), "\u{FEFF}# Title\nbody");
        // Over a caller's cap the read is refused by size, with the fix.
        let err = doc.read_capped(5).unwrap_err().to_string();
        assert!(err.contains("Split it into smaller files"), "{err}");
        // An unchecked identity (the file did not exist at the check) reads
        // whatever the path names now.
        let doc = CheckedDocument {
            path: doc.path.clone(),
            identity: None,
        };
        assert_eq!(doc.read().unwrap(), "\u{FEFF}# Title\nbody");
    }

    /// A document over the cap is refused with its size and the fix (split
    /// it), before any byte is read — the metadata says enough.
    #[test]
    fn a_document_over_the_cap_is_refused_with_the_fix() {
        let s = Scratch::new("cap");
        let file = s.0.join("big.md");
        let len = MAX_DOCUMENT_BYTES + 1;
        std::fs::write(&file, vec![b'x'; len as usize]).unwrap();
        let doc = checked(&file);
        let err = doc.read().unwrap_err().to_string();
        assert!(err.contains("16.0 MiB"), "{err}");
        assert!(err.contains("Split it into smaller files"), "{err}");

        // The human's read path refuses it the same way.
        let err = read_document_following(&file, MAX_DOCUMENT_BYTES).unwrap_err();
        assert!(err.contains("Split it into smaller files"), "{err}");
        // And the byte reader reports nothing rather than truncating.
        assert_eq!(read_bytes_following(&file, 4).unwrap(), None);
    }

    /// A document that is not UTF-8 text names the encoding it is (UTF-16,
    /// from its byte order mark) or where the invalid byte sits, and how to
    /// convert it — the bare "stream did not contain valid UTF-8" named
    /// neither.
    #[test]
    fn a_document_that_is_not_utf8_says_what_it_is() {
        let s = Scratch::new("utf8");
        for (name, bytes, what) in [
            ("le.md", b"\xFF\xFEa\x00b\x00".as_slice(), "UTF-16 text"),
            ("be.md", b"\xFE\xFF\x00a".as_slice(), "UTF-16 text"),
        ] {
            let file = s.0.join(name);
            std::fs::write(&file, bytes).unwrap();
            let err = checked(&file).read().unwrap_err().to_string();
            assert!(err.contains(what), "{name}: {err}");
            assert!(err.contains("convert the file to UTF-8"), "{name}: {err}");
        }

        // Latin-1 text names the offending byte and its line.
        let file = s.0.join("latin.md");
        std::fs::write(&file, b"line one\nline tw\xE9\n").unwrap();
        let err = checked(&file).read().unwrap_err().to_string();
        assert!(err.contains("byte 17"), "{err}");
        assert!(err.contains("line 2"), "{err}");
        assert!(err.contains("iconv -f WINDOWS-1252 -t UTF-8"), "{err}");
    }

    /// Anything that is not a regular file is refused as such: a directory,
    /// and on Unix a FIFO — refused on its metadata, before the open that
    /// would block the reader.
    #[test]
    fn a_document_that_is_not_a_regular_file_is_refused() {
        let s = Scratch::new("regular");
        let err = read_document_following(&s.0, MAX_DOCUMENT_BYTES).unwrap_err();
        assert!(err.contains("not a regular file"), "{err}");
        assert!(not_regular().to_string().contains("not a regular file"));

        // A FIFO named like a document cannot hang the reader: its
        // metadata refuses it before the non-blocking open is even tried.
        #[cfg(unix)]
        {
            let fifo = s.0.join("named.md");
            let c = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
            assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o644) }, 0);
            let err = read_document_following(&fifo, MAX_DOCUMENT_BYTES).unwrap_err();
            assert!(err.contains("not a regular file"), "{err}");
            let err = checked(&fifo).read().unwrap_err().to_string();
            assert!(err.contains("not a regular file"), "{err}");
        }
    }

    /// The human's read follows a link, as opening a file does; the byte
    /// reader of an embed does too, bounded by its cap.
    #[test]
    fn the_human_read_follows_links_and_the_byte_reader_is_bounded() {
        let s = Scratch::new("follow");
        let real = s.0.join("real.md");
        std::fs::write(&real, "# real").unwrap();
        assert_eq!(
            read_document_following(&real, MAX_DOCUMENT_BYTES).unwrap(),
            "# real"
        );
        assert_eq!(read_bytes_following(&real, 6).unwrap().unwrap(), b"# real");

        #[cfg(unix)]
        {
            let link = s.0.join("link.md");
            std::os::unix::fs::symlink(&real, &link).unwrap();
            assert_eq!(
                read_document_following(&link, MAX_DOCUMENT_BYTES).unwrap(),
                "# real"
            );
            assert_eq!(read_bytes_following(&link, 6).unwrap().unwrap(), b"# real");
        }

        // A missing file is the OS's error, not a misread one.
        let err = read_document_following(&s.0.join("gone.md"), MAX_DOCUMENT_BYTES).unwrap_err();
        assert!(!err.is_empty());
    }

    /// A final or intermediate component swapped for a link between the
    /// check and the read was followed to another file.
    #[cfg(unix)]
    #[test]
    fn refuses_a_link_swapped_in_after_the_check() {
        let dir = std::env::temp_dir().join(format!("mdopener-docread-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let secret = dir.join("id_rsa");
        std::fs::write(&secret, "BEGIN PRIVATE KEY").unwrap();

        let notes = dir.join("notes.md");
        std::fs::write(&notes, "# notes").unwrap();
        let doc = checked(&notes);
        assert_eq!(doc.read_capped(MAX_DOCUMENT_BYTES).unwrap(), "# notes");
        std::fs::remove_file(&notes).unwrap();
        std::os::unix::fs::symlink(&secret, &notes).unwrap();
        let err = doc.read_capped(MAX_DOCUMENT_BYTES).unwrap_err().to_string();
        assert!(err.contains("symbolic link"), "{err}");

        let real = dir.join("real");
        std::fs::create_dir(&real).unwrap();
        std::fs::write(real.join("plan.md"), "# plan").unwrap();
        let other = dir.join("other");
        std::fs::create_dir(&other).unwrap();
        std::fs::write(other.join("plan.md"), "SECRET PLAN").unwrap();
        let doc = checked(&real.join("plan.md"));
        std::fs::rename(&real, dir.join("real-old")).unwrap();
        std::os::unix::fs::symlink(&other, &real).unwrap();
        let err = doc.read_capped(MAX_DOCUMENT_BYTES).unwrap_err().to_string();
        assert!(err.contains("changed after it was checked"), "{err}");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
