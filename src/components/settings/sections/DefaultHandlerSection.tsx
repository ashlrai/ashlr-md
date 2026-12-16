import { useEffect, useState } from "react";
import type { DefaultHandlerStatus } from "../../../lib/defaultHandler";
import { errorText } from "../../../lib/errorText";
import { SpinnerIcon } from "../icons";
import type { InstallStatus } from "../types";

/**
 * Why the current default Markdown app could not be detected, and the exact
 * next step to fix or set it manually.
 */
export function unknownHandlerMessage(reason: string): string {
  switch (reason) {
    case "dev-unbundled":
      return "Couldn't check the default app because Ashlr MD is running unbundled (dev mode). Install the packaged app, or click Open system settings… to set it manually.";
    case "helper-missing":
      return "Couldn't check the default app because the mdopener-setdefault helper is missing from this install. Reinstall Ashlr MD, or click Open system settings… to set it manually.";
    case "helper-exec-failed":
      return "Couldn't check the default app because mdopener-setdefault could not be launched. Reinstall Ashlr MD, or click Open system settings… to set it manually.";
    case "xdg-missing":
      return "Couldn't check the default app because `xdg-mime` is not installed. Install `xdg-utils` (for example `sudo apt install xdg-utils`), or set the default in your desktop settings.";
    case "xdg-query-failed":
      return "Couldn't check the default app because `xdg-mime query default text/markdown` failed. Run `xdg-mime default 'Ashlr MD.desktop' text/markdown` in a terminal, or use your desktop settings.";
    default:
      return "Couldn't determine the current default app. Click Open system settings… to choose Ashlr MD for .md files manually.";
  }
}

/** "Set as default Markdown app" — tri-state, mirrors the top banner. */
export function DefaultHandlerSection() {
  const [status, setStatus] = useState<InstallStatus>({ kind: "idle" });
  const [handler, setHandler] = useState<DefaultHandlerStatus | null>(null);

  // Re-check on open AND on window focus, so confirming in System Settings is
  // reflected here without reopening the panel.
  useEffect(() => {
    let cancelled = false;
    const check = () => {
      void import("../../../lib/defaultHandler").then(({ defaultHandlerStatus }) =>
        defaultHandlerStatus().then((s) => {
          if (!cancelled) setHandler(s);
        }),
      );
    };
    check();
    const onFocus = () => check();
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  async function makeDefault() {
    setStatus({ kind: "busy" });
    try {
      const { setDefaultMdHandler, defaultHandlerStatus } = await import(
        "../../../lib/defaultHandler"
      );
      await setDefaultMdHandler();
      setHandler(await defaultHandlerStatus());
      setStatus({ kind: "ok", path: "" });
    } catch (e) {
      setStatus({ kind: "error", message: errorText(e) });
    }
  }

  async function showHelp() {
    const { openDefaultAppsHelp } = await import("../../../lib/defaultHandler");
    void openDefaultAppsHelp();
  }

  const busy = status.kind === "busy";
  const isDefault = handler?.state === "default";
  const isUnknown = handler?.state === "unknown";
  const canSet = handler?.canSet ?? false;

  return (
    <div className="settings-cli">
      <p className="settings-description">
        Make Ashlr MD the app that opens when you double-click a{" "}
        <code className="settings-inline-code">.md</code> file in Finder.
      </p>
      <div className="settings-cli-row">
        {isDefault ? (
          <span className="settings-cli-result settings-result-ok">
            ✓ Ashlr MD is your default
          </span>
        ) : isUnknown ? (
          <>
            <button type="button" className="settings-action-btn" onClick={showHelp}>
              Open system settings…
            </button>
            <span className="settings-cli-result settings-description-muted">
              {unknownHandlerMessage(handler?.reason ?? "unknown")}
            </span>
          </>
        ) : (
          <button
            type="button"
            className="settings-action-btn"
            onClick={canSet ? makeDefault : showHelp}
            disabled={busy}
            aria-busy={busy}
          >
            {busy && <SpinnerIcon />}
            {canSet ? "Set as default" : "Show me how"}
          </button>
        )}
        {status.kind === "error" && (
          <span className="settings-cli-result settings-result-error">
            {status.message}
          </span>
        )}
      </div>
    </div>
  );
}
