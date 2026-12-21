import { useMemo } from "react";
import { detectDocKind } from "../../lib/agent-detect";
import { parseCanvas } from "../../lib/canvas";
import { formatShortcut } from "../../lib/keymap";
import { useSettledContent } from "../../lib/settledContent";
import { counted, plural } from "../../lib/values";
import { computeDocStats } from "../../lib/wordcount";
import { useDocumentStore } from "../../store/documentStore";
import { THEMES, useSettingsStore } from "../../store/settingsStore";

export function StatusBar() {
  const path = useDocumentStore((s) => s.path);
  // Counted after a typing pause: each count rescans the whole document.
  const content = useSettledContent();
  const isDirty = useDocumentStore((s) => s.isDirty);
  const theme = useSettingsStore((s) => s.theme);
  const themeLabel = THEMES.find((t) => t.id === theme)?.label ?? "";

  const isCanvas = path?.toLowerCase().endsWith(".canvas") ?? false;
  const stats = useMemo(() => computeDocStats(content), [content]);
  // Surface live task progress for agent plan/checklist docs (instant payoff).
  const tasks = useMemo(() => detectDocKind(content), [content]);
  // For a canvas, word count is meaningless — show node/edge counts instead.
  const canvasInfo = useMemo(() => {
    if (!isCanvas) return null;
    const r = parseCanvas(content);
    return r.ok ? { nodes: r.canvas.nodes.length, edges: r.canvas.edges.length } : null;
  }, [isCanvas, content]);

  if (!path) {
    return (
      <footer className="statusbar">
        <span className="spacer" />
        <span className="status-item">{themeLabel}</span>
      </footer>
    );
  }

  return (
    <footer className="statusbar">
      {isCanvas ? (
        <span className="status-item">
          Canvas
          {canvasInfo
            ? ` · ${counted(canvasInfo.nodes, "node")} · ${counted(canvasInfo.edges, "edge")}`
            : ""}
        </span>
      ) : (
        <>
          <span className="status-item">
            {stats.words.toLocaleString()} word{plural(stats.words)}
          </span>
          <span className="status-item">{stats.minutes} min read</span>
          {tasks.taskTotal > 0 && (
            <span className="status-item" title="Checklist progress in this document">
              {tasks.taskDone} / {tasks.taskTotal} task{plural(tasks.taskTotal)}
            </span>
          )}
        </>
      )}
      <span className="spacer" />
      <span className="status-item">
        {isDirty ? `Unsaved (${formatShortcut("mod+s")} to save)` : "Saved"}
      </span>
      <span className="status-item">{themeLabel}</span>
    </footer>
  );
}
