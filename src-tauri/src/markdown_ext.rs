//! Which file names count as a Markdown document, for the app and the two
//! CLI binaries (`mdopen`, `mdopener-mcp`) through `#[path]`: the same
//! extension list everywhere, so a file one of them opens the others open
//! too.

use std::path::Path;

/// Extensions the app opens (any case; the leading `.` is implied). Kept in
/// step with `MARKDOWN_EXT`/`FILE_EXT` in `src/lib/docLinks.ts`.
pub const MD_EXTENSIONS: &[&str] = &["md", "markdown", "mdown", "mkd", "mdx"];

/// Whether `path`'s file name has a Markdown extension (dotfile or not).
pub fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| MD_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Whether the (resolved) path's file name is one the app opens: a Markdown
/// extension and not a dotfile. Only mdopen calls it; in the app and the
/// MCP server the two halves are judged separately for worded refusals.
#[allow(dead_code)]
pub fn is_markdown_document_name(path: &Path) -> bool {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    is_markdown(path) && !name.starts_with('.')
}
