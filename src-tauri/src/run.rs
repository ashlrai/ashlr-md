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

/// Execute `cmd` via `sh -c` and capture its output. Runs on Tokio so it
/// never blocks the UI thread.
#[tauri::command]
pub async fn run_shell(cmd: String) -> Result<RunOutput, String> {
    let output = Command::new("sh")
        .arg("-c")
        .arg(&cmd)
        .output()
        .await
        .map_err(|e| format!("Could not start the `sh` shell to run the command: {e}. Check that /bin/sh exists and is executable (`ls -l /bin/sh`), then run it again."))?;

    Ok(RunOutput {
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        success: output.status.success(),
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::run_shell;

    #[tokio::test]
    async fn a_command_reports_its_output_and_success() {
        let out = run_shell("printf 'hi\\n'; printf 'warn\\n' >&2".into())
            .await
            .unwrap();
        assert_eq!(out.stdout, "hi\n");
        assert_eq!(out.stderr, "warn\n");
        assert!(out.success);
    }

    /// A failing command is an `Ok` result the UI can show, not an `Err`.
    #[tokio::test]
    async fn a_failing_command_is_a_result_not_an_error() {
        let out = run_shell("echo nope >&2; exit 3".into()).await.unwrap();
        assert!(!out.success);
        assert_eq!(out.stderr, "nope\n");
        assert_eq!(out.stdout, "");
    }

    /// Fenced blocks are multi-line scripts; the shell runs all of them, and a
    /// command that is not found fails the run.
    #[tokio::test]
    async fn a_multi_line_block_runs_whole_and_an_unknown_command_fails() {
        let out = run_shell("a=1\nb=2\necho $((a+b))".into()).await.unwrap();
        assert_eq!(out.stdout, "3\n");
        assert!(out.success);

        let out = run_shell("no-such-command-ashlr-md".into()).await.unwrap();
        assert!(!out.success);
        assert!(!out.stderr.is_empty());
    }

    /// Output that is not UTF-8 is shown with replacement characters, not lost.
    #[tokio::test]
    async fn output_that_is_not_utf8_is_decoded_lossily() {
        let out = run_shell("printf 'a\\377b'".into()).await.unwrap();
        assert_eq!(out.stdout, "a\u{fffd}b");
    }
}
