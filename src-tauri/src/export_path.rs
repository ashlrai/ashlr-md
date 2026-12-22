//! Where a headless export may be written: the rule both the app's `/export`
//! IPC endpoint and the `export` MCP tool (which includes this file) apply to
//! an output path. The app writes there without asking, so only a file with
//! the format's own extension, not a dotfile and not a symbolic link, in an
//! existing directory is accepted. Std only, so the MCP server can share it
//! as is.

use std::path::{Path, PathBuf};

/// File extensions an output path may carry for each headless export format.
/// pdf has none: it goes through the system print dialog.
pub fn export_extensions(format: &str) -> &'static [&'static str] {
    match format {
        "html" => &["html", "htm"],
        "docx" => &["docx"],
        "epub" => &["epub"],
        _ => &[],
    }
}

/// Check the absolute output path `abs` for `format` and return it with its
/// directory resolved (symlinks followed). `field` names the argument in the
/// error, as the caller spells it (`output_path`, `outputPath`).
pub fn checked_export_path(abs: &Path, format: &str, field: &str) -> Result<PathBuf, String> {
    if format == "pdf" {
        return Err(format!(
            "`{field}` is not supported for pdf: pdf export goes through the \
             system print dialog. Use html, docx or epub with `{field}`, or omit \
             `{field}` to print to PDF."
        ));
    }
    let allowed = export_extensions(format);
    let sample_ext = allowed.first().copied().unwrap_or("html");
    if !abs.is_absolute() {
        return Err(format!(
            "`{field}` '{}' must be an absolute path so Ashlr MD knows exactly where to write. \
             Pass a full path (for example '/tmp/export.{sample_ext}').",
            abs.display()
        ));
    }
    let name = abs.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if name.starts_with('.') || !allowed.contains(&ext.as_str()) {
        return Err(format!(
            "`{field}` '{}' must name a {format} file ({}), not a dotfile. \
             Use a filename ending in .{sample_ext} without a leading dot, then retry.",
            abs.display(),
            allowed
                .iter()
                .map(|e| format!(".{e}"))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    let parent = abs.parent().filter(|d| !d.as_os_str().is_empty());
    let dir = parent
        .and_then(|d| std::fs::canonicalize(d).ok())
        .filter(|d| d.is_dir())
        .ok_or_else(|| {
            let create_hint = match parent {
                Some(p) => format!("create it first (`mkdir -p '{}'`) and retry", p.display()),
                None => "pass a path inside an existing directory and retry".to_string(),
            };
            format!(
                "`{field}` '{}': the directory does not exist; {create_hint}.",
                abs.display()
            )
        })?;
    let out = dir.join(name);
    if out.is_dir() {
        return Err(format!(
            "`{field}` '{}' is a directory, not a file. Pass a file path inside it, for example '{}'.",
            out.display(),
            out.join(format!("export.{sample_ext}")).display()
        ));
    }
    // A symbolic link there is refused, not followed: an html export is
    // written through a link into the file it points to, so `report.html`
    // linked to `~/.bashrc` passed the extension check and had the export
    // written over the shell profile.
    if std::fs::symlink_metadata(&out).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(format!(
            "`{field}` '{}' is a symbolic link, and exports refuse to follow symlinks. \
             Pass the real destination file path or a new filename instead.",
            out.display()
        ));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::checked_export_path;
    use crate::test_stub::Scratch;

    /// An output path that is a symbolic link was accepted by its name's
    /// extension, and an html export is written through the link.
    #[cfg(unix)]
    #[test]
    fn a_symbolic_link_is_refused_not_followed() {
        let s = Scratch::new("export-path-link");
        let dir = &s.0;
        let target = dir.join("profile");
        std::fs::write(&target, "export PATH=x").unwrap();
        std::os::unix::fs::symlink(&target, dir.join("report.html")).unwrap();
        std::os::unix::fs::symlink(dir.join("gone"), dir.join("dangling.html")).unwrap();

        for name in ["report.html", "dangling.html"] {
            let err = checked_export_path(&dir.join(name), "html", "output_path").unwrap_err();
            assert!(err.contains("symbolic link"), "{name}: {err}");
        }
        assert!(checked_export_path(&dir.join("new.html"), "html", "output_path").is_ok());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "export PATH=x");
    }

    #[test]
    fn export_path_refusals_explain_why_and_how_to_fix() {
        let s = Scratch::new("export-path-err");
        let dir = &s.0;

        let rel = checked_export_path(std::path::Path::new("rel.html"), "html", "output_path")
            .unwrap_err();
        assert!(rel.contains("must be an absolute path"), "{rel}");
        assert!(rel.contains("/tmp/export.html"), "{rel}");

        let bad_ext =
            checked_export_path(&dir.join("notes.md"), "docx", "output_path").unwrap_err();
        assert!(bad_ext.contains("ending in .docx"), "{bad_ext}");

        let missing_dir = dir.join("missing-sub").join("out.epub");
        let miss = checked_export_path(&missing_dir, "epub", "output_path").unwrap_err();
        assert!(miss.contains("mkdir -p"), "{miss}");

        let sub = dir.join("subdir.html");
        std::fs::create_dir(&sub).unwrap();
        let is_dir = checked_export_path(&sub, "html", "output_path").unwrap_err();
        assert!(
            is_dir.contains("is a directory") && is_dir.contains("export.html"),
            "{is_dir}"
        );
    }

    /// What the app will write without asking: only the format's own
    /// extension (any case), never a dotfile, and pdf never (it prints).
    #[test]
    fn only_a_plain_file_with_the_formats_extension_is_accepted() {
        let s = Scratch::new("export-path-names");
        let dir = &s.0;
        let real = std::fs::canonicalize(dir).unwrap();

        for (name, format) in [
            ("a.html", "html"),
            ("a.HTM", "html"),
            ("a.Docx", "docx"),
            ("a.epub", "epub"),
            ("a.b.html", "html"),
        ] {
            let out = checked_export_path(&dir.join(name), format, "output_path")
                .unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(out, real.join(name));
        }
        for (name, format) in [
            (".html", "html"),
            (".hidden.html", "html"),
            ("a.html", "docx"),
            ("a.docx", "html"),
            ("a", "epub"),
            ("a.html.exe", "html"),
        ] {
            let err = checked_export_path(&dir.join(name), format, "output_path").unwrap_err();
            assert!(err.contains("must name a"), "{name} as {format}: {err}");
        }

        let pdf = checked_export_path(&dir.join("a.pdf"), "pdf", "outputPath").unwrap_err();
        assert!(
            pdf.contains("`outputPath` is not supported for pdf") && pdf.contains("print to PDF"),
            "{pdf}"
        );
        let unknown = checked_export_path(&dir.join("a.html"), "rtf", "output_path").unwrap_err();
        assert!(unknown.contains("must name a rtf file"), "{unknown}");
    }

    /// The directory is resolved, so the path handed back is the real one
    /// even when it was spelled through a link or `..`.
    #[cfg(unix)]
    #[test]
    fn the_directory_is_resolved_before_the_file_is_named() {
        let s = Scratch::new("export-path-dir");
        let dir = &s.0;
        let real = dir.join("real");
        std::fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, dir.join("link")).unwrap();
        let canon = std::fs::canonicalize(&real).unwrap();

        let via_link = checked_export_path(&dir.join("link/o.html"), "html", "f").unwrap();
        assert_eq!(via_link, canon.join("o.html"));
        let via_dots = checked_export_path(&real.join("../real/o.html"), "html", "f").unwrap();
        assert_eq!(via_dots, canon.join("o.html"));
    }
}
