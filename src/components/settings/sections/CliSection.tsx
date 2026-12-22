import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { errorText } from "../../../lib/errorText";
import { SpinnerIcon } from "../icons";
import type { InstallStatus } from "../types";

/** What `install_cli` returns (`CliInstalled` in `cli_install.rs`). */
interface CliInstalled {
  path: string;
  /** How to put the install folder on PATH, when it may not be there. */
  pathNote: string | null;
}

/**
 * Installs the `mdopen` CLI companion via Tauri IPC. An install into a folder
 * that may not be on PATH (`~/.local/bin`) also says how to add it: it used
 * to report only where it landed, and `mdopen` then was "command not found".
 */
export function CliSection() {
  const [status, setStatus] = useState<InstallStatus>({ kind: "idle" });

  async function install() {
    setStatus({ kind: "busy" });
    try {
      const { path, pathNote } = await invoke<CliInstalled>("install_cli");
      setStatus({ kind: "ok", path, note: pathNote ?? undefined });
    } catch (e) {
      setStatus({ kind: "error", message: errorText(e) });
    }
  }

  const busy = status.kind === "busy";

  return (
    <div className="settings-cli">
      <p className="settings-description">
        <code className="settings-inline-code">mdopen</code> is a CLI companion that
        opens any Markdown file directly in Ashlr MD from your terminal.
      </p>
      <div className="settings-cli-row">
        <button
          type="button"
          className="settings-action-btn"
          onClick={install}
          disabled={busy}
          aria-busy={busy}
        >
          {busy && <SpinnerIcon />}
          Install <code>mdopen</code>
        </button>
        {status.kind === "ok" && (
          <span className="settings-cli-result settings-result-ok">
            Installed at <code className="settings-inline-code">{status.path}</code>
          </span>
        )}
        {status.kind === "error" && (
          <span className="settings-cli-result settings-result-error">
            {status.message}
          </span>
        )}
      </div>
      {status.kind === "ok" && status.note && (
        <p className="settings-description">{status.note}</p>
      )}
    </div>
  );
}
