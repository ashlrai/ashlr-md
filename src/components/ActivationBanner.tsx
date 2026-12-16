/**
 * ActivationBanner.tsx — the agent-aware first-run nudge.
 *
 * When a brand-new user opens a file Ashlr recognizes as agent output (a plan,
 * diff, or multi-file doc) and they haven't yet watched a folder, offer one
 * click to watch that file's folder — turning a one-shot open into the standing
 * "Ashlr is where my agent's work lands" loop. Shows once; dismissible.
 */

import { useMemo } from "react";
import { unwatchDirectory } from "../lib/activity";
import { detectDocKind } from "../lib/agent-detect";
import { dirName } from "../lib/path";
import { useSettledContent } from "../lib/settledContent";
import { useActivationStore } from "../store/activationStore";
import { useActivityStore } from "../store/activityStore";
import { useDocumentStore } from "../store/documentStore";
import { useUiStore } from "../store/uiStore";

export function ActivationBanner() {
  const activatedAt = useActivationStore((s) => s.activatedAt);
  const dismissed = useActivationStore((s) => s.agentPromptDismissed);
  const dismiss = useActivationStore((s) => s.dismissAgentPrompt);
  const path = useDocumentStore((s) => s.path);
  const content = useSettledContent();
  const watchedDir = useActivityStore((s) => s.watchedDir);
  const setWatchedDir = useActivityStore((s) => s.setWatchedDir);
  const openActivity = useUiStore((s) => s.openActivity);

  // Show only for a first-time user, on a recognized agent doc with a folder,
  // and only if they aren't already watching one (guards a wiped activationStore).
  // The document is analysed only when the banner could show: after the
  // first run it never does, and the scan used to run on every keystroke.
  const eligible = activatedAt == null && !dismissed && !!path && !watchedDir;
  const kind = useMemo(
    () => (eligible ? detectDocKind(content).kind : null),
    [eligible, content],
  );
  const isAgentDoc = kind === "plan" || kind === "diff" || kind === "multi-file";
  if (!eligible || !path || !isAgentDoc) return null;

  const folder = dirName(path) ?? path;

  return (
    <div className="change-banner" role="status">
      <span className="change-banner-text">
        Ashlr spotted an agent {kind}. Watch this folder to catch new ones live.
      </span>
      <div className="change-banner-actions">
        <button
          type="button"
          className="banner-btn banner-btn-primary"
          onClick={async () => {
            // Mirror the command flow: stop any prior watch, set the new folder
            // (marks activation), then open the drawer (which starts the watch).
            await unwatchDirectory().catch(() => {});
            setWatchedDir(folder);
            openActivity();
          }}
        >
          Watch this folder
        </button>
        <button
          type="button"
          className="banner-btn"
          onClick={() => dismiss()}
          aria-label="Dismiss this suggestion"
        >
          Not now
        </button>
      </div>
    </div>
  );
}
