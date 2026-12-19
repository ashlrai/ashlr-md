//! The file extensions Ashlr MD opens as Markdown, and the file-name checks
//! built on them.
//!
//! Shared by the app crate (`crate::markdown_ext`), `mdopen` and
//! `mdopener-mcp`, which include this file by `#[path]` (as they do
//! `launch.rs`); the list and the checks used to be a copy in each binary.
//! It must only use `std`. The TypeScript mirror is `MARKDOWN_EXTENSIONS` in
//! `src/lib/path.ts`.

use std::path::Path;

/// Extensions a file name may carry for Ashlr MD to open it, without the
/// leading dot.
pub const MD_EXTENSIONS: &[&str] = &["md", "markdown", "mdown", "mkd", "mdx"];

/// Whether `path`'s extension is one of [`MD_EXTENSIONS`], in any case.
pub fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| MD_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Whether the path's file name is one the app opens: a Markdown extension
/// and not a dotfile. Only `mdopen` calls it today; the other crates include
/// this file for [`MD_EXTENSIONS`]/[`is_markdown`].
#[allow(dead_code)]
pub fn is_markdown_document_name(path: &Path) -> bool {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    is_markdown(path) && !name.starts_with('.')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_extensions_match_in_any_case() {
        assert!(is_markdown(Path::new("/notes/a.md")));
        assert!(is_markdown(Path::new("/notes/a.MD")));
        assert!(is_markdown(Path::new("/notes/a.mDx")));
        assert!(!is_markdown(Path::new("/notes/a.txt")));
        assert!(!is_markdown(Path::new("/notes/Makefile")));
    }

    #[test]
    fn a_document_name_is_markdown_and_not_a_dotfile() {
        assert!(is_markdown_document_name(Path::new("/notes/a.md")));
        // A dotfile with a Markdown extension is still a dotfile.
        assert!(!is_markdown_document_name(Path::new("/notes/.env.md")));
        assert!(!is_markdown_document_name(Path::new("/notes/a.txt")));
        // No file name at all is not a document name.
        assert!(!is_markdown_document_name(Path::new("..")));
    }
}
