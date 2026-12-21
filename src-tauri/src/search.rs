//! Cross-file full-text search.
//!
//! Greps a caller-supplied list of files (recent documents + the watched
//! folder) for a query string, in Rust, so the webview never has to read every
//! file into memory. Case-insensitive substring match; returns per-file line
//! matches with a trimmed snippet around each hit.

use crate::doc_read::{read_document_following, CheckedDocument, MAX_DOCUMENT_BYTES};
use crate::line_breaks;
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    /// 1-based line number of the match.
    pub line_no: usize,
    /// Trimmed snippet of the matching line, elided with … when long.
    pub snippet: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchResult {
    pub path: String,
    pub file_name: String,
    pub matches: Vec<SearchMatch>,
}

/// A listed file the search could not read, with the reason ("it is not
/// UTF-8 text (byte 5 is not valid UTF-8, on line 2). ..."), so `/search`
/// can tell an agent it was not searched instead of dropping it in silence.
#[derive(Serialize, Debug, PartialEq)]
pub struct UnreadFile {
    pub path: String,
    pub reason: String,
}

/// Per-file match cap so one huge file can't dominate the result list.
const MAX_MATCHES_PER_FILE: usize = 8;
/// Characters of context to keep on each side of a match in the snippet.
const SNIPPET_RADIUS: usize = 48;

/// Search `paths` for `query` (case-insensitive). Missing/unreadable files are
/// skipped, and so are files that are not regular files or are larger than
/// 16 MiB ([`MAX_DOCUMENT_BYTES`]): a FIFO in the list blocked the search
/// forever, and a huge file was read whole into memory. `limit` caps the
/// number of files returned (default 200).
///
/// An async command, run on a blocking thread: Tauri v2 runs a sync command
/// on the main thread, so a search over a big folder froze the whole window
/// (typing, scrolling, the spinner) until it finished.
#[tauri::command]
pub async fn search_files(
    paths: Vec<String>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<FileSearchResult>, String> {
    tauri::async_runtime::spawn_blocking(move || search_paths(paths, query, limit))
        .await
        .map_err(|e| format!("The search could not finish ({e}). Search again to retry."))
}

/// [`search_files`] for several queries (the words of a question): the files
/// are read once and checked against each, so the cost does not grow with the
/// number of words. Entry `i` is the result for `queries[i]`.
#[tauri::command]
pub async fn search_files_terms(
    paths: Vec<String>,
    queries: Vec<String>,
    limit: Option<usize>,
) -> Result<Vec<Vec<FileSearchResult>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_terms_with(
            paths,
            &queries,
            limit,
            |p| p.as_str(),
            |p| read_document_following(Path::new(p), MAX_DOCUMENT_BYTES),
        )
        .0
    })
    .await
    .map_err(|e| format!("The search could not finish ({e}). Search again to retry."))
}

#[cfg(test)]
thread_local! {
    /// How many searches ran on this thread, so a test can tell where one ran.
    static SEARCHES_HERE: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// The search behind [`search_files`], on the calling thread.
fn search_paths(paths: Vec<String>, query: String, limit: Option<usize>) -> Vec<FileSearchResult> {
    #[cfg(test)]
    SEARCHES_HERE.with(|n| n.set(n.get() + 1));
    search_with(
        paths,
        query,
        limit,
        |p| p.as_str(),
        |p| read_document_following(Path::new(p), MAX_DOCUMENT_BYTES),
    )
    .0
}

/// [`search_files`] for an agent (`/search`): each document is read only if
/// it is still the file its path check saw, so a link swapped in after the
/// check is not followed (see [`crate::doc_read`]). Also returns the
/// documents it could not read (not UTF-8, over 16 MiB, refused), each with
/// the reason: they used to be dropped in silence, so a word in one came back
/// as no hits.
pub(crate) fn search_checked(
    docs: Vec<CheckedDocument>,
    query: String,
    limit: Option<usize>,
) -> (Vec<FileSearchResult>, Vec<UnreadFile>) {
    search_with(
        docs,
        query,
        limit,
        |d| d.path.as_str(),
        |d| d.read_capped(MAX_DOCUMENT_BYTES).map_err(|e| e.to_string()),
    )
}

/// The search itself: `read` gives an item's text, or why it could not be
/// read. An item that no longer exists (moved or deleted since it was
/// listed) is skipped in silence; any other unread item is returned with its
/// reason.
fn search_with<T>(
    items: Vec<T>,
    query: String,
    limit: Option<usize>,
    path_of: impl Fn(&T) -> &str,
    read: impl Fn(&T) -> Result<String, String>,
) -> (Vec<FileSearchResult>, Vec<UnreadFile>) {
    let (mut per_term, unread) = search_terms_with(items, &[query], limit, path_of, read);
    (per_term.pop().unwrap_or_default(), unread)
}

/// [`search_with`] for several queries at once: each item is read one time and
/// checked against every query, so a library search over k terms costs one
/// pass over the files, not k. Entry `i` of the result is what a search for
/// `queries[i]` alone returns (its own `limit`, its own order); a query that
/// is blank gets nothing.
fn search_terms_with<T>(
    items: Vec<T>,
    queries: &[String],
    limit: Option<usize>,
    path_of: impl Fn(&T) -> &str,
    read: impl Fn(&T) -> Result<String, String>,
) -> (Vec<Vec<FileSearchResult>>, Vec<UnreadFile>) {
    let needles: Vec<String> = queries.iter().map(|q| q.trim().to_lowercase()).collect();
    let mut results: Vec<Vec<FileSearchResult>> = needles.iter().map(|_| Vec::new()).collect();
    let mut unread = Vec::new();
    if needles.iter().all(|n| n.is_empty()) {
        return (results, unread);
    }
    let cap = limit.unwrap_or(200);

    for item in items {
        // Stop once every query that can still match has its `cap` files.
        let open = |i: usize, found: &[Vec<FileSearchResult>]| {
            !needles[i].is_empty() && found[i].len() < cap
        };
        if !(0..needles.len()).any(|i| open(i, &results)) {
            break;
        }
        let content = match read(&item) {
            Ok(content) => content,
            Err(reason) => {
                let path = path_of(&item);
                if std::fs::symlink_metadata(path).is_ok() {
                    unread.push(UnreadFile {
                        path: path.to_string(),
                        reason,
                    });
                }
                continue;
            }
        };

        // For ASCII text and an ASCII needle, lower-casing is one cheap pass
        // over the file (shared by every needle), and most files lack the
        // needle: one search over the whole text then skips them, where
        // lower-casing every line cost an allocation per line. Other text
        // takes the per-line path in `scan`.
        let ascii_lower = content.is_ascii().then(|| content.to_ascii_lowercase());
        for i in 0..needles.len() {
            if !open(i, &results) {
                continue;
            }
            let matches = scan(&content, ascii_lower.as_deref(), &needles[i]);
            if matches.is_empty() {
                continue;
            }
            let path = path_of(&item).to_string();
            let file_name = Path::new(&path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(path.as_str())
                .to_string();
            results[i].push(FileSearchResult {
                path,
                file_name,
                matches,
            });
        }
    }

    (results, unread)
}

/// The matching lines of `content` for the lower-cased `needle`;
/// `ascii_lower` is `content` ASCII-lower-cased when it is all ASCII.
fn scan(content: &str, ascii_lower: Option<&str>, needle: &str) -> Vec<SearchMatch> {
    let mut lower_lines = None;
    if let Some(lower) = ascii_lower.filter(|_| needle.is_ascii()) {
        if !lower.contains(needle) {
            return Vec::new();
        }
        // ASCII lower-casing keeps every byte offset, so the lower-cased text
        // splits into lines exactly where `content` does.
        lower_lines = Some(line_breaks::lines(lower));
    }

    let mut matches = Vec::new();
    // `\r`, `\n` and `\r\n` each end a line, as the editor numbers them.
    for (i, line) in line_breaks::lines(content).enumerate() {
        if matches.len() >= MAX_MATCHES_PER_FILE {
            break;
        }
        let hit = match lower_lines.as_mut() {
            Some(lower) => lower.next().is_some_and(|l| l.contains(needle)),
            None => line.to_lowercase().contains(needle),
        };
        if hit {
            matches.push(SearchMatch {
                line_no: i + 1,
                snippet: make_snippet(line, needle),
            });
        }
    }
    matches
}

/// Build a snippet of `line` centered on the first case-insensitive occurrence
/// of `needle_lower`, with ellipses when content is trimmed off either end.
fn make_snippet(line: &str, needle_lower: &str) -> String {
    let trimmed = line.trim_start();
    let lower = trimmed.to_lowercase();
    let byte_pos = lower.find(needle_lower).unwrap_or(0);
    let chars: Vec<char> = trimmed.chars().collect();
    // Lower-casing can change the number of characters (`İ` becomes `i̇`,
    // two), so a position in `lower` is not one in `trimmed`: counting it
    // there put the snippet's start past its end, and slicing panicked (the
    // IPC worker or the search command died on a line of Turkish capitals).
    // Map each byte of `lower` back to the character of `trimmed` it came
    // from; per character, lower-casing gives the same byte lengths as the
    // whole-string `to_lowercase` (its final-sigma rule swaps σ for ς).
    let mut owner = Vec::with_capacity(lower.len() + 1);
    for (i, c) in chars.iter().enumerate() {
        let len: usize = c.to_lowercase().map(char::len_utf8).sum();
        owner.extend(std::iter::repeat_n(i, len));
    }
    owner.push(chars.len());
    let at = |byte: usize| owner.get(byte).copied().unwrap_or(chars.len());
    let char_pos = at(byte_pos);
    let match_end = at(byte_pos + needle_lower.len()).max(char_pos);

    let start = char_pos.saturating_sub(SNIPPET_RADIUS).min(chars.len());
    let end = (match_end + SNIPPET_RADIUS).min(chars.len());

    let mut snippet = String::new();
    if start > 0 {
        snippet.push('…');
    }
    snippet.extend(&chars[start..end]);
    if end < chars.len() {
        snippet.push('…');
    }
    snippet
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_md(name: &str, body: &str) -> String {
        let mut p = std::env::temp_dir();
        p.push(format!("mdopener-search-test-{name}.md"));
        let mut f = std::fs::File::create(&p).unwrap();
        f.write_all(body.as_bytes()).unwrap();
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn empty_query_returns_nothing() {
        let path = temp_md("empty", "hello world");
        assert!(search_paths(vec![path], "  ".into(), None).is_empty());
    }

    #[test]
    fn finds_case_insensitive_matches_with_line_numbers() {
        let path = temp_md("hit", "alpha\nBeta Gamma\ndelta");
        let res = search_paths(vec![path], "beta".into(), None);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].matches.len(), 1);
        assert_eq!(res[0].matches[0].line_no, 2);
        assert!(res[0].matches[0].snippet.contains("Beta"));
    }

    /// A lone `\r` (an old Mac file) ends a line, as `\n` and `\r\n` do
    /// and as the editor numbers lines: the whole file was line 1.
    #[test]
    fn counts_lone_cr_as_a_line_break() {
        let path = temp_md("cr", "alpha\rbeta\r\ngamma beta\ndelta\rbeta");
        let res = search_paths(vec![path], "beta".into(), None);
        let lines: Vec<_> = res[0].matches.iter().map(|m| m.line_no).collect();
        assert_eq!(lines, vec![2, 3, 5]);
        assert_eq!(res[0].matches[0].snippet, "beta");
    }

    /// The search panel read every listed file whole: a FIFO in the list
    /// blocked the search forever, and a huge file went into memory. Both
    /// are now skipped.
    #[test]
    fn skips_a_fifo_and_a_file_over_16_mib() {
        let dir = std::env::temp_dir().join(format!("mdopener-search-cap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let big = dir.join("big.md");
        let mut f = std::fs::File::create(&big).unwrap();
        f.write_all(b"needle\n").unwrap();
        f.set_len(MAX_DOCUMENT_BYTES + 1).unwrap();
        let small = dir.join("small.md");
        std::fs::write(&small, "needle").unwrap();
        let mut paths = vec![big.to_string_lossy().into_owned()];
        #[cfg(unix)]
        {
            let fifo = dir.join("pipe.md");
            let ok = std::process::Command::new("mkfifo")
                .arg(&fifo)
                .status()
                .unwrap()
                .success();
            assert!(ok, "mkfifo failed");
            paths.push(fifo.to_string_lossy().into_owned());
        }
        paths.push(small.to_string_lossy().into_owned());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(search_paths(paths, "needle".into(), None));
        });
        let res = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("the search blocked on a FIFO");
        let found: Vec<_> = res.iter().map(|r| r.file_name.as_str()).collect();
        assert_eq!(found, vec!["small.md"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ASCII text takes a faster path (one lower-case pass, whole-file
    /// pre-check); it must find what the per-line path finds, line numbers
    /// included, and text with non-ASCII characters must still match by
    /// Unicode lower-casing (`K` is the Kelvin sign, which lower-cases to `k`).
    #[test]
    fn ascii_fast_path_agrees_with_the_unicode_path() {
        let ascii = "Alpha\r\nNEEDLE one\rnone\nnoodle Needle\n\nlast needle";
        let res = search_paths(vec![temp_md("fast-ascii", ascii)], "Needle".into(), None);
        let lines: Vec<_> = res[0].matches.iter().map(|m| m.line_no).collect();
        assert_eq!(lines, vec![2, 4, 6]);
        let absent = temp_md("fast-absent", "alpha\nbeta");
        assert!(search_paths(vec![absent], "needle".into(), None).is_empty());

        let kelvin = temp_md("fast-kelvin", "caf\u{e9}\n\u{212a}ey");
        let res = search_paths(vec![kelvin], "key".into(), None);
        assert_eq!(res[0].matches[0].line_no, 2);
        // A non-ASCII needle against ASCII text finds nothing, as before.
        let res = search_paths(vec![temp_md("fast-nonascii", "cafe")], "café".into(), None);
        assert!(res.is_empty());
    }

    /// One pass over the files answers every term as a search for that term
    /// alone would: same hits, same order, its own `limit`, blank terms empty.
    #[test]
    fn several_terms_in_one_pass_match_one_search_each() {
        let docs: Vec<String> = (0..6)
            .map(|i| {
                let body = format!(
                    "Alpha {i}\ncaf\u{e9} beta\n\u{212a}ey line\n{}",
                    if i % 2 == 0 { "gamma gamma" } else { "none" }
                );
                temp_md(&format!("terms-{i}"), &body)
            })
            .collect();
        let terms: Vec<String> = ["alpha", "gamma", "  ", "key", "caf\u{e9}", "absent"]
            .iter()
            .map(|t| t.to_string())
            .collect();
        for limit in [None, Some(2)] {
            let (together, unread) = search_terms_with(
                docs.clone(),
                &terms,
                limit,
                |p| p.as_str(),
                |p| read_document_following(Path::new(p), MAX_DOCUMENT_BYTES),
            );
            assert!(unread.is_empty());
            assert_eq!(together.len(), terms.len());
            for (term, got) in terms.iter().zip(&together) {
                let alone = search_paths(docs.clone(), term.clone(), limit);
                let key = |r: &[FileSearchResult]| {
                    r.iter()
                        .map(|f| {
                            let lines: Vec<_> = f
                                .matches
                                .iter()
                                .map(|m| (m.line_no, m.snippet.clone()))
                                .collect();
                            (f.path.clone(), lines)
                        })
                        .collect::<Vec<_>>()
                };
                assert_eq!(key(got), key(&alone), "term {term:?}, limit {limit:?}");
            }
            assert!(together[2].is_empty(), "a blank term finds nothing");
            assert!(!together[3].is_empty(), "Kelvin sign matches `key`");
        }
    }

    /// Files are read once, however many terms; an unreadable one is
    /// reported once.
    #[test]
    fn several_terms_read_each_file_once() {
        let reads = std::cell::Cell::new(0);
        let (hits, unread) = search_terms_with(
            vec!["a.md".to_string(), "/no/such/ever.md".to_string()],
            &["one".into(), "two".into(), "three".into()],
            None,
            |p| p.as_str(),
            |p| {
                reads.set(reads.get() + 1);
                if p == "a.md" {
                    Ok("one two".into())
                } else {
                    Err("unreadable".into())
                }
            },
        );
        assert_eq!(reads.get(), 2);
        assert_eq!(hits.iter().map(Vec::len).collect::<Vec<_>>(), vec![1, 1, 0]);
        assert!(unread.is_empty(), "a path that does not exist is skipped");
    }

    #[test]
    fn skips_missing_files() {
        let res = search_paths(vec!["/no/such/file.md".into()], "x".into(), None);
        assert!(res.is_empty());
    }

    /// `İ` lower-cases to two characters, so a match after many of them was
    /// placed past the end of the line and the snippet slice panicked.
    #[test]
    fn snippet_survives_lowercase_that_changes_length() {
        let line = format!("{}needle tail", "İ".repeat(100));
        let s = make_snippet(&line, "needle");
        assert!(s.starts_with('…'), "{s}");
        assert!(s.contains("needle tail"), "{s}");
        assert_eq!(s.chars().filter(|&c| c == 'İ').count(), SNIPPET_RADIUS);
        // A match inside the expanded characters still yields a snippet.
        let s = make_snippet(&"İ".repeat(200), "i\u{307}");
        assert!(s.contains('İ'), "{s}");
    }

    #[test]
    fn snippet_elides_long_lines() {
        let long = format!("{}NEEDLE{}", "a".repeat(100), "b".repeat(100));
        let path = temp_md("long", &long);
        let res = search_paths(vec![path], "needle".into(), None);
        assert!(res[0].matches[0].snippet.starts_with('…'));
        assert!(res[0].matches[0].snippet.ends_with('…'));
    }

    /// `search_files` was a sync command, which Tauri v2 runs on the main
    /// thread, so a big search froze the window. The search now runs on a
    /// blocking thread, and the thread that awaits the command never runs it.
    #[test]
    fn search_files_runs_off_the_calling_thread() {
        let path = temp_md("async", "one\ntwo needle\n");
        let res = tauri::async_runtime::block_on(search_files(vec![path], "needle".into(), None))
            .unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].matches[0].line_no, 2);
        assert_eq!(
            SEARCHES_HERE.with(|n| n.get()),
            0,
            "the search ran on the calling thread"
        );
    }
}
