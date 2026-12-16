//! Install the `mdopen` CLI helper into a standard system PATH location.
//!
//! On macOS/Linux the command tries `/usr/local/bin` first (writable on
//! developer machines), and falls back to `~/.local/bin` (always writable, XDG
//! convention), creating a symlink to the bundled sidecar. On Windows it copies
//! `mdopen.exe` into `~/.local/bin`, which the user must add to `PATH`.
//!
//! The **Install mdopen** button in Preferences (Command-line tool section,
//! `src/components/settings/sections/CliSection.tsx`) calls it:
//! ```ts
//! import { invoke } from "@tauri-apps/api/core";
//! const path = await invoke<string>("install_cli");
//! ```

use std::path::{Path, PathBuf};

use crate::agent_setup::{
    posix_single_quote, resolve_sidecar_binary, sidecar_file_name,
};

/// Attempt to install the `mdopen` sidecar as a CLI tool on `$PATH`.
///
/// Returns the absolute path where the binary was linked/copied on success.
#[tauri::command]
pub fn install_cli(app: tauri::AppHandle) -> Result<String, String> {
    // Same lookup as Settings' agent setup, so Windows finds `mdopen.exe`.
    let sidecar_path = PathBuf::from(resolve_sidecar_binary(&app, "mdopen")?);
    let file_name = sidecar_file_name("mdopen");

    let mut refused = Vec::new();
    for &dir_str in install_dirs(cfg!(windows)) {
        let dir = expand_tilde(dir_str);
        match try_install(&sidecar_path, &dir, &file_name) {
            Ok(dest) => return Ok(dest.to_string_lossy().into_owned()),
            Err(e) => refused.push(format!("{}: {e}", dir.display())),
        }
    }

    Err(install_failed(&sidecar_path, &file_name, &refused))
}

/// The error when no candidate directory took the install: each one with why
/// it refused, and the exact command that finishes it by hand. It used to
/// hold a literal `$(path to sidecar)` placeholder, which named nothing.
fn install_failed(sidecar: &Path, file_name: &str, refused: &[String]) -> String {
    let dirs = refused.join("; ");
    if cfg!(windows) {
        format!(
            "Could not install mdopen ({dirs}). Copy {} into a folder on your PATH, \
             then run `mdopen --help` to check it.",
            sidecar.display()
        )
    } else {
        format!(
            "Could not install mdopen ({dirs}). To install it anyway, run \
             `sudo install -m 755 {} /usr/local/bin/{file_name}`, then check \
             `mdopen --help`.",
            posix_single_quote(&sidecar.to_string_lossy())
        )
    }
}

/// Candidate install directories, in preference order. `/usr/local/bin` is a
/// Unix location; on Windows it would resolve to `\usr\local\bin` on the
/// current drive, so only the per-user `~/.local/bin` is tried there. Neither
/// is on a stock Windows `PATH`.
fn install_dirs(windows: bool) -> &'static [&'static str] {
    if windows {
        &["~/.local/bin"]
    } else {
        &["/usr/local/bin", "~/.local/bin"]
    }
}

/// Attempt to create a symlink (preferred) or copy the binary into `dir` as
/// `file_name` (`mdopen`, or `mdopen.exe` on Windows).
fn try_install(src: &Path, dir: &Path, file_name: &str) -> Result<PathBuf, std::io::Error> {
    std::fs::create_dir_all(dir)?;

    let dest = dir.join(file_name);

    // Remove a stale symlink or binary first (idempotent).
    if dest.exists() || dest.symlink_metadata().is_ok() {
        std::fs::remove_file(&dest)?;
    }

    // Prefer symlinks: the sidecar is updated in-place when the app updates.
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(src, &dest)?;
    }
    #[cfg(not(unix))]
    {
        std::fs::copy(src, &dest)?;
    }

    Ok(dest)
}

/// Expand a leading `~` to the user's home directory.
fn expand_tilde(s: &str) -> PathBuf {
    if let Some(rest) = s.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn windows_skips_the_unix_system_dir() {
        assert_eq!(install_dirs(true), ["~/.local/bin"]);
        assert_eq!(install_dirs(false), ["/usr/local/bin", "~/.local/bin"]);
    }

    /// A refused install names each directory and why it refused, then gives
    /// the real command with the actual sidecar path — the old message held a
    /// literal `$(path to sidecar)` placeholder, which named nothing.
    #[test]
    fn a_refused_install_names_each_dir_and_the_manual_command() {
        let src = Path::new("/opt/Ashlr MD/bin/mdopen");
        let refused = vec![
            "/usr/local/bin: Permission denied (os error 13)".to_string(),
            "/home/u/.local/bin: Read-only file system (os error 30)".to_string(),
        ];
        let msg = install_failed(src, "mdopen", &refused);
        assert!(msg.starts_with("Could not install mdopen ("), "{msg}");
        assert!(msg.contains("/usr/local/bin: Permission denied"), "{msg}");
        assert!(msg.contains("/home/u/.local/bin: Read-only"), "{msg}");
        if cfg!(windows) {
            assert!(msg.contains("Copy /opt/Ashlr MD/bin/mdopen"), "{msg}");
            assert!(msg.contains("folder on your PATH"), "{msg}");
        } else {
            assert!(
                msg.contains("sudo install -m 755 '/opt/Ashlr MD/bin/mdopen' /usr/local/bin/mdopen"),
                "{msg}"
            );
            assert!(msg.ends_with("`mdopen --help`."), "{msg}");
        }
    }

    #[test]
    fn install_uses_the_given_file_name_and_replaces_a_stale_entry() {
        let root = std::env::temp_dir().join(format!("md-cli-install-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let src = root.join("app/mdopen.exe");
        fs::create_dir_all(src.parent().unwrap()).unwrap();
        fs::write(&src, "synthetic fixture; never executed").unwrap();
        let bin = root.join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join("mdopen.exe"), "stale").unwrap();

        let dest = try_install(&src, &bin, "mdopen.exe").unwrap();
        assert_eq!(dest, bin.join("mdopen.exe"));
        assert_eq!(
            fs::read_to_string(&dest).unwrap(),
            "synthetic fixture; never executed"
        );
        assert!(!bin.join("mdopen").exists());
        let _ = fs::remove_dir_all(&root);
    }
}
