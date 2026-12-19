import { ask } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";
import { toast } from "../store/toastStore";
import { errorText } from "./errorText";
import { flushBuffers } from "./unsavedBuffers";

/**
 * Check GitHub Releases for a newer signed build. If one exists, ask the user
 * (never auto-installs silently), then download, install, and relaunch.
 *
 * A `check()` failure no-ops gracefully — dev / unpackaged builds and being
 * offline are not errors worth a toast. A failure after the user said yes is
 * said, or the click reads as a hang.
 */
export async function checkForUpdates(): Promise<void> {
  const update = await check().catch(() => null);
  if (!update) return;

  let yes = false;
  try {
    yes = await ask(`Ashlr MD ${update.version} is available. Install it now?`, {
      title: "Update available",
      kind: "info",
      okLabel: "Install",
      cancelLabel: "Later",
    });
  } catch {
    return; // the prompt itself could not be shown
  }
  if (!yes) return;

  try {
    await update.downloadAndInstall();
    // The relaunch closes the window without asking: keep unsaved text
    // for the new version to put back.
    flushBuffers();
    await relaunch();
  } catch (e) {
    // It used to fall into the same silent catch as `check()`, so a download
    // that never finished looked exactly like "no update found".
    toast.error(
      `The update to ${update.version} did not finish: ${errorText(e)}. ` +
        "Try again later, or install it from the Ashlr MD releases page.",
    );
  }
}
