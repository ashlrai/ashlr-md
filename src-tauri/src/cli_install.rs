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
//! const { path, pathNote } = await invoke<CliInstalled>("install_cli");
//! ```

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::agent_setup::{posix_single_quote, resolve_sidecar_binary, sidecar_file_name};

/// Where **Install mdopen** put `mdopen`, and what the user still has to do
/// for a terminal to find it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliInstalled {
    /// The absolute path of the link or copy.
    path: String,
    /// How to put the install folder on `PATH`, when it may not be there
    /// ([`path_note`]); `None` when `mdopen` already runs from a terminal.
    path_note: Option<String>,
}

/// Attempt to install the `mdopen` sidecar as a CLI tool on `$PATH`.
///
/// Returns where the binary was linked/copied on success, with a note when
/// that folder may not be on `PATH`.
#[tauri::command]
pub fn install_cli(app: tauri::AppHandle) -> Result<CliInstalled, String> {
    // Same lookup as Settings' agent setup, so Windows finds `mdopen.exe`.
    let sidecar_path = PathBuf::from(resolve_sidecar_binary(&app, "mdopen")?);
    let file_name = sidecar_file_name("mdopen");

    let mut refused = Vec::new();
    for &dir_str in install_dirs(cfg!(windows)) {
        // A leading `~` is the home directory (shared with mdopener-mcp).
        let dir = PathBuf::from(&*crate::mdopener_dir::expand_home(dir_str));
        match try_install(&sidecar_path, &dir, &file_name) {
            Ok(dest) => {
                let path_var = std::env::var_os("PATH");
                return Ok(CliInstalled {
                    path: dest.to_string_lossy().into_owned(),
                    path_note: path_note(&dir, path_var.as_deref(), Host::current()),
                });
            }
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

/// The platform the path note is written for.
#[derive(Clone, Copy)]
enum Host {
    MacOs,
    Windows,
    OtherUnix,
}

impl Host {
    fn current() -> Self {
        if cfg!(windows) {
            Host::Windows
        } else if cfg!(target_os = "macos") {
            Host::MacOs
        } else {
            Host::OtherUnix
        }
    }
}

/// What the user must do before `mdopen` runs from a terminal, when `dir`
/// (where it was installed) may not be on their `PATH`. The install used to
/// report only "Installed at …": on Windows, and on a Mac with no writable
/// `/usr/local/bin`, it lands in `~/.local/bin`, which a stock `PATH` lacks,
/// so `mdopen` then said "command not found" (`scripts/install.sh` already
/// warned about this; the app did not).
///
/// `/usr/local/bin` is on every stock macOS and Linux shell `PATH`, so it
/// needs no note, although an app started from the Dock or Finder has a
/// shorter `PATH` without it. Any other folder needs one unless `path_var`
/// (the app's `PATH`) lists it. On macOS that `PATH` is launchd's, which
/// lists none of the user's folders, so a Mac install there always gets the
/// note; it says "if it isn't already" for that reason.
fn path_note(dir: &Path, path_var: Option<&OsStr>, host: Host) -> Option<String> {
    if !matches!(host, Host::Windows) && dir == Path::new("/usr/local/bin") {
        return None;
    }
    let listed = path_var
        .map(|v| std::env::split_paths(v).any(|p| same_dir(&p, dir, host)))
        .unwrap_or(false);
    if listed {
        return None;
    }
    let shown = dir.display();
    Some(match host {
        Host::Windows => format!(
            "{shown} is not on your PATH yet. Add it to your user Path (Start, \"Edit \
             environment variables for your account\"), then open a new terminal and run \
             `mdopen --help`."
        ),
        Host::MacOs | Host::OtherUnix => {
            let rc = if matches!(host, Host::MacOs) {
                "~/.zshrc"
            } else {
                "~/.bashrc"
            };
            // Inside the single-quoted `echo` argument, a folder with no
            // shell-special characters is written as is; any other is
            // spliced in quoted, so the line still writes it literally.
            let raw = dir.to_string_lossy();
            let plain = raw
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "/._-+@".contains(c));
            let spliced = if plain {
                raw.into_owned()
            } else {
                format!("'{}'", posix_single_quote(&raw))
            };
            format!(
                "Add {shown} to your PATH if it isn't already: run \
                 `echo 'export PATH=\"{spliced}:$PATH\"' >> {rc}`, then open a new \
                 terminal and run `mdopen --help`."
            )
        }
    })
}

/// Whether two `PATH` entries name the same folder: a trailing separator
/// does not count, and Windows compares without regard to case.
fn same_dir(entry: &Path, dir: &Path, host: Host) -> bool {
    if matches!(host, Host::Windows) {
        let norm = |p: &Path| {
            p.to_string_lossy()
                .trim_end_matches(['\\', '/'])
                .replace('/', "\\")
                .to_lowercase()
        };
        norm(entry) == norm(dir)
    } else {
        entry == dir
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
                msg.contains(
                    "sudo install -m 755 '/opt/Ashlr MD/bin/mdopen' /usr/local/bin/mdopen"
                ),
                "{msg}"
            );
            assert!(msg.ends_with("`mdopen --help`."), "{msg}");
        }
    }

    fn path_of(dirs: &[&str]) -> std::ffi::OsString {
        std::env::join_paths(dirs).unwrap()
    }

    /// The bug: an install into `~/.local/bin` (always on Windows, and on a
    /// Mac with no writable `/usr/local/bin`) reported only "Installed at",
    /// and `mdopen` then said "command not found". Such an install now says
    /// how to put the folder on `PATH`; one into `/usr/local/bin`, or into a
    /// folder the `PATH` lists, says nothing more.
    #[test]
    fn an_install_off_path_says_how_to_put_it_on_path() {
        let local = Path::new("/home/u/.local/bin");
        let stock = path_of(&["/usr/bin", "/bin"]);

        let mac = path_note(local, Some(&stock), Host::MacOs).expect("note on macOS");
        assert!(
            mac.starts_with("Add /home/u/.local/bin to your PATH"),
            "{mac}"
        );
        assert!(
            mac.contains("`echo 'export PATH=\"/home/u/.local/bin:$PATH\"' >> ~/.zshrc`"),
            "{mac}"
        );
        assert!(mac.ends_with("run `mdopen --help`."), "{mac}");
        let linux = path_note(local, Some(&stock), Host::OtherUnix).expect("note on Linux");
        assert!(linux.contains(">> ~/.bashrc`"), "{linux}");
        assert!(path_note(local, None, Host::OtherUnix).is_some());

        // On PATH already (a trailing slash does not matter): no note.
        let with_local = path_of(&["/usr/bin", "/home/u/.local/bin/"]);
        assert_eq!(path_note(local, Some(&with_local), Host::OtherUnix), None);
        // `/usr/local/bin` is on every stock shell PATH, even when the app's
        // own PATH (launchd's, from the Dock) leaves it out.
        let usr_local = Path::new("/usr/local/bin");
        assert_eq!(path_note(usr_local, Some(&stock), Host::MacOs), None);
        assert_eq!(path_note(usr_local, None, Host::OtherUnix), None);
    }

    /// Windows: the user Path is edited in a dialog, and `PATH` entries
    /// match without regard to case or a trailing backslash.
    #[cfg(windows)]
    #[test]
    fn a_windows_install_off_path_names_the_user_path_setting() {
        let dir = Path::new(r"C:\Users\u\.local\bin");
        let note = path_note(dir, Some(&path_of(&[r"C:\Windows"])), Host::Windows).unwrap();
        assert!(
            note.starts_with(r"C:\Users\u\.local\bin is not on your PATH yet."),
            "{note}"
        );
        assert!(
            note.contains("Edit environment variables for your account"),
            "{note}"
        );
        let listed = path_of(&[r"C:\Windows", r"c:\users\U\.local\bin\"]);
        assert_eq!(path_note(dir, Some(&listed), Host::Windows), None);
    }

    /// The shell line in the note, pasted into a terminal, writes the
    /// folder exactly, also when its name has a space or an apostrophe.
    #[cfg(unix)]
    #[test]
    fn the_suggested_shell_line_writes_the_folder_literally() {
        let root = std::env::temp_dir().join(format!("md-cli-note-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        for dir in [
            "/home/u/.local/bin",
            "/Users/Jo Smith/.local/bin",
            "/home/o'neil/bin",
        ] {
            let note = path_note(Path::new(dir), None, Host::OtherUnix).unwrap();
            let line = note.split('`').nth(1).expect("a command in backticks");
            let rc = root.join("rc");
            let _ = fs::remove_file(&rc);
            let line = line.replace("~/.bashrc", &posix_single_quote(&rc.to_string_lossy()));
            let ok = std::process::Command::new("sh")
                .arg("-c")
                .arg(&line)
                .status()
                .unwrap()
                .success();
            assert!(ok, "{line}");
            assert_eq!(
                fs::read_to_string(&rc).unwrap(),
                format!("export PATH=\"{dir}:$PATH\"\n"),
                "{line}"
            );
        }
        let _ = fs::remove_dir_all(&root);
    }

    /// The window reads the result as `{ path, pathNote }`.
    #[test]
    fn the_result_reaches_the_window_in_camel_case() {
        let done = CliInstalled {
            path: "/home/u/.local/bin/mdopen".into(),
            path_note: Some("Add it".into()),
        };
        assert_eq!(
            serde_json::to_value(&done).unwrap(),
            serde_json::json!({ "path": "/home/u/.local/bin/mdopen", "pathNote": "Add it" })
        );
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
