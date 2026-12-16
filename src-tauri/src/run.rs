//! Run a shell command from a fenced code block.
//!
//! Only invoked after the user explicitly confirms in the UI (the renderer
//! shows a "Run this command?" prompt). Runs the user's own document's code on
//! their own machine — there is no implicit/automatic execution.

use serde::Serialize;
use tokio::process::Command;

#[derive(Serialize)]
pub struct RunOutput {
    pub stdout: String,
    pub stderr: String,
    pub success: bool,
}

/// The error when `sh` cannot be started, with the platform's way forward.
/// Windows has no `sh`, so it used to read as a fault in the app when the
/// answer is to run the command in a shell Windows does have.
fn shell_spawn_error(e: &std::io::Error) -> String {
    let next = if cfg!(windows) {
        "Windows has no `sh`: run the command in Git Bash or WSL instead, or \
         paste it into a terminal yourself."
    } else {
        "Check that a POSIX `sh` is on PATH, or run the command in a terminal \
         yourself."
    };
    format!("Could not start the `sh` shell to run the command: {e}. {next}")
}

/// Execute `cmd` via `sh -c` and capture its output. Runs on Tokio so it
/// never blocks the UI thread.
#[tauri::command]
pub async fn run_shell(cmd: String) -> Result<RunOutput, String> {
    let output = Command::new("sh")
        .arg("-c")
        .arg(&cmd)
        .output()
        .await
        .map_err(|e| shell_spawn_error(&e))?;

    Ok(RunOutput {
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        success: output.status.success(),
    })
}

#[cfg(test)]
mod tests {
    use super::shell_spawn_error;

    /// A spawn failure names the platform's shell to use instead. It used to
    /// end on the OS reason, so a Windows user — who has no `sh` — read it as
    /// a fault in the app.
    #[test]
    fn a_shell_spawn_error_names_the_shell_to_use() {
        let e = std::io::Error::new(std::io::ErrorKind::NotFound, "program not found");
        let msg = shell_spawn_error(&e);
        assert!(msg.contains("Could not start the `sh` shell"), "{msg}");
        assert!(msg.contains("program not found"), "{msg}");
        if cfg!(windows) {
            assert!(msg.contains("Git Bash or WSL"), "{msg}");
        } else {
            assert!(msg.contains("POSIX"), "{msg}");
        }
    }
}
