/**
 * commands.ts — central command + keymap registry.
 *
 * This is the single source of truth for every user-invokable action in the
 * app. The command palette renders it, and App.tsx drives ALL global keyboard
 * shortcuts from it via the keymap engine, so a command's canonical shortcut
 * string lives in exactly one place.
 *
 * To add a feature's command(s): append a `Command` to the array returned by
 * `getCommands()` (see the EXTENSION POINT comment below). Carry a `when()`
 * predicate for availability and a `shortcut` string if it should bind a key.
 */

import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useActivityStore } from "../store/activityStore";
import { useAIStore } from "../store/aiStore";
import { useDocumentStore } from "../store/documentStore";
import { THEMES, type ThemeId, useSettingsStore } from "../store/settingsStore";
import { toast } from "../store/toastStore";
import { useUiStore } from "../store/uiStore";
import { unwatchDirectory } from "./activity";
import { failureText } from "./errorText";
import { ShownExportError } from "./exportErrors";
import { exportTitle } from "./exportName";
import { pickAndOpen } from "./openFile";
import { getSourceView } from "./sourceSearchBridge";
import { buildEmptyTable } from "./tableEditor";
import { waitForElement } from "./waitForElement";

// The export and rich-text-copy modules (and the KaTeX CSS they inline) are
// loaded on first use, not at startup; most sessions never export or copy.
const exportLib = () => import("./export");
const richTextLib = () => import("./copyRichText");

/**
 * Export needs the read view's `.markdown-body` in the DOM. Switch to read view
 * if needed, wait for it to render, then export — and surface any failure as a
 * toast (the palette commands call this directly, with no dialog to show errors).
 */
async function runExport(fn: (name: string) => Promise<unknown>): Promise<void> {
  const doc = useDocumentStore.getState();
  if (!doc.path) return;
  if (doc.viewMode !== "read") {
    doc.setViewMode("read");
    await waitForElement(".markdown-body");
  }
  try {
    await fn(exportTitle(doc.fileName));
  } catch (e) {
    // A failed write was toasted by the export already; anything else
    // says why (an Error's reason was dropped: "Export failed").
    if (e instanceof ShownExportError) return;
    toast.error(
      `Export failed: ${failureText(e, "Retry, or export as HTML instead.")}`,
    );
  }
}

/**
 * Prompt for a folder and start watching it for agent Markdown activity.
 * The drawer's effects re-issue the OS watch + initial listing when the
 * watched folder changes, so this just needs to set it (and open the drawer).
 */
async function pickAndWatchFolder(): Promise<void> {
  const selected = await openDialog({ directory: true, multiple: false });
  if (typeof selected !== "string") return;
  await unwatchDirectory().catch(() => {});
  useActivityStore.getState().setWatchedDir(selected);
  useUiStore.getState().openActivity();
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Command {
  /** Stable, unique id (also used as a React key). */
  id: string;
  /** Display title, e.g. "Switch to Read view". */
  title: string;
  /** Section heading the command is grouped under in the palette. */
  group: string;
  /** Optional secondary text shown muted beside/under the title. */
  hint?: string;
  /** Extra search terms for the fuzzy matcher (not displayed). */
  keywords?: string[];
  /**
   * Canonical shortcut string, e.g. "mod+k", "mod+1", "mod+shift+l".
   * Parsed by ../lib/keymap. Commands without one are palette-only.
   */
  shortcut?: string;
  /** Availability predicate. Defaults to always-available when omitted. */
  when?: () => boolean;
  /** Perform the action. */
  run: () => void | Promise<void>;
}

/** Section labels — exported so the palette can order groups deterministically. */
export const COMMAND_GROUPS = [
  "File",
  "View",
  "Edit",
  "AI",
  "Appearance",
  "App",
  "Help",
] as const;

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/**
 * Build the live command list from the current store state.
 *
 * Called fresh each time the palette opens (and by the global key handler),
 * so `when()` predicates and store getters always read current values. Store
 * actions are read via `getState()` so commands stay valid outside React.
 */
export function getCommands(): Command[] {
  const doc = useDocumentStore.getState;
  const ui = useUiStore.getState;
  const ai = useAIStore.getState;
  const settings = useSettingsStore.getState;

  const hasDoc = () => doc().path != null;

  const commands: Command[] = [
    // ── File ──────────────────────────────────────────────────────────────
    {
      id: "file.open",
      title: "Open file…",
      group: "File",
      keywords: ["open", "file", "browse"],
      shortcut: "mod+o",
      run: () => pickAndOpen(),
    },
    {
      id: "file.save",
      title: "Save",
      group: "File",
      keywords: ["save", "write", "disk"],
      shortcut: "mod+s",
      when: hasDoc,
      run: async () => {
        await doc().save();
      },
    },
    {
      id: "file.saveAs",
      title: "Save As…",
      group: "File",
      keywords: ["save", "as", "rename", "copy", "write", "disk"],
      when: hasDoc,
      run: async () => {
        await doc().saveAs();
      },
    },
    {
      id: "file.export.html",
      title: "Export as HTML…",
      group: "File",
      keywords: ["export", "html", "share"],
      when: hasDoc,
      run: () => runExport(async (name) => (await exportLib()).exportHtml(name)),
    },
    {
      id: "file.export.pdf",
      title: "Export as PDF…",
      group: "File",
      keywords: ["export", "pdf", "print", "share"],
      when: hasDoc,
      run: () => runExport(async (name) => (await exportLib()).exportPdf(name)),
    },
    {
      id: "file.export.docx",
      title: "Export as Word…",
      group: "File",
      keywords: ["export", "docx", "word", "share"],
      when: hasDoc,
      run: () => runExport(async (name) => (await exportLib()).exportDocx(name)),
    },
    {
      id: "file.export.epub",
      title: "Export as EPUB…",
      group: "File",
      keywords: ["export", "epub", "ebook", "book", "kindle", "reader"],
      // EPUB is gated behind a setting (default on) so users who never touch
      // e-readers can hide it from the palette entirely.
      when: () => hasDoc() && settings().epubEnabled,
      run: () => runExport(async (name) => (await exportLib()).exportEpub(name)),
    },
    {
      id: "file.export.dialog",
      title: "Export…",
      group: "File",
      hint: "Choose a format",
      keywords: ["export", "save as", "pdf", "html", "docx", "word"],
      shortcut: "mod+e",
      when: hasDoc,
      run: () => ui().openExport(),
    },
    {
      id: "file.close",
      title: "Close document",
      group: "File",
      keywords: ["close", "shut"],
      when: hasDoc,
      run: () => doc().close(),
    },
    {
      id: "file.openInObsidian",
      title: "Open in Obsidian",
      group: "File",
      keywords: ["obsidian", "vault", "external", "reveal"],
      when: hasDoc,
      run: async () => {
        const path = doc().path;
        if (!path) return;
        try {
          await invoke("open_in_obsidian", { path });
        } catch (e) {
          // The backend's own message already asks "is it installed?" and
          // names what failed; errorText translates any OS reason inside it.
          toast.error(
            failureText(e, "Check that Obsidian is installed, then try again."),
          );
          console.warn("[open in obsidian]", e);
        }
      },
    },

    // ── View ──────────────────────────────────────────────────────────────
    {
      id: "view.read",
      title: "Switch to Read view",
      group: "View",
      keywords: ["read", "preview", "render", "view"],
      shortcut: "mod+1",
      when: hasDoc,
      run: () => doc().setViewMode("read"),
    },
    {
      id: "view.edit",
      title: "Switch to Edit view",
      group: "View",
      keywords: ["edit", "wysiwyg", "write", "view"],
      shortcut: "mod+2",
      when: hasDoc,
      run: () => doc().setViewMode("edit"),
    },
    {
      id: "view.source",
      title: "Switch to Source view",
      group: "View",
      keywords: ["source", "raw", "markdown", "code", "view"],
      shortcut: "mod+3",
      when: hasDoc,
      run: () => doc().setViewMode("source"),
    },
    {
      id: "view.split.toggle",
      title: "Toggle split preview",
      group: "View",
      hint: "Editor + live preview",
      keywords: ["split", "preview", "side by side", "dual", "pane"],
      shortcut: "mod+\\",
      when: () => hasDoc() && doc().viewMode !== "read",
      run: () => doc().toggleSplitView(),
    },
    {
      id: "view.zen.toggle",
      title: "Toggle Zen mode",
      group: "View",
      hint: "Distraction-free",
      keywords: ["zen", "focus", "distraction free", "fullscreen", "minimal"],
      shortcut: "mod+shift+z",
      run: () => ui().toggleZen(),
    },
    {
      id: "find.document",
      title: "Find in document",
      group: "View",
      keywords: ["find", "search", "locate", "highlight"],
      shortcut: "mod+f",
      when: hasDoc,
      run: async () => {
        const mode = doc().viewMode;
        if (mode === "source") {
          const cm = getSourceView();
          if (cm) {
            const { openSearchPanel } = await import("@codemirror/search");
            openSearchPanel(cm);
            cm.focus();
          }
        } else if (mode === "edit") {
          // Milkdown has no find UI — switch to read, then open the bar once the
          // read view is actually in the DOM (else the first highlight is empty).
          doc().setViewMode("read");
          void waitForElement(".markdown-body").then(() => ui().openFind());
        } else {
          ui().openFind();
        }
      },
    },
    {
      id: "find.replace",
      title: "Find and replace",
      group: "View",
      hint: "Source view",
      keywords: ["replace", "substitute", "find", "swap"],
      shortcut: "mod+alt+f",
      when: hasDoc,
      run: () => {
        // Replace is source-only; switch there, then open the panel once mounted.
        if (doc().viewMode !== "source") doc().setViewMode("source");
        window.setTimeout(async () => {
          const cm = getSourceView();
          if (cm) {
            const { openSearchPanel } = await import("@codemirror/search");
            openSearchPanel(cm);
            cm.focus();
          }
        }, 60);
      },
    },
    {
      id: "view.search.toggle",
      title: "Search across files",
      group: "View",
      hint: "Recent & watched files",
      keywords: ["search", "files", "grep", "project", "global", "across"],
      shortcut: "mod+shift+f",
      run: () => ui().toggleSearch(),
    },

    // ── AI ────────────────────────────────────────────────────────────────
    {
      id: "ai.toggle",
      title: "Toggle AI assistant",
      group: "AI",
      keywords: ["ai", "assistant", "chat", "sidebar", "copilot"],
      shortcut: "mod+l",
      run: () => ai().toggle(),
    },

    // ── Appearance ──────────────────────────────────────────────────────────
    {
      id: "theme.cycle",
      title: "Cycle theme",
      group: "Appearance",
      keywords: ["theme", "appearance", "dark", "light", "cycle"],
      shortcut: "mod+shift+l",
      run: () => settings().cycleTheme(),
    },
    ...THEMES.map(
      (t): Command => ({
        id: `theme.set.${t.id}`,
        title: `Set theme: ${t.label}`,
        group: "Appearance",
        keywords: ["theme", "appearance", t.label.toLowerCase()],
        when: () => settings().theme !== (t.id as ThemeId),
        run: () => settings().setTheme(t.id),
      }),
    ),

    // ── App ───────────────────────────────────────────────────────────────
    {
      id: "app.commandPalette",
      title: "Command palette",
      group: "App",
      keywords: ["command", "palette", "search", "menu"],
      shortcut: "mod+k",
      run: () => ui().toggleCommandPalette(),
    },
    {
      id: "app.settings",
      title: "Open settings",
      group: "App",
      keywords: ["settings", "preferences", "config", "options"],
      shortcut: "mod+,",
      run: () => ui().openSettings(),
    },
    {
      id: "help.shortcuts",
      title: "Keyboard shortcuts",
      group: "Help",
      hint: "Every shortcut on one sheet",
      keywords: ["keyboard", "shortcuts", "keys", "hotkeys", "cheat sheet", "help"],
      shortcut: "mod+/",
      run: () => ui().openShortcuts(),
    },

    // ── Agent Activity ────────────────────────────────────────────────────
    {
      id: "view.activity.toggle",
      title: "Toggle Agent Activity",
      group: "View",
      hint: "Live agent Markdown",
      keywords: ["activity", "agent", "watch", "drawer", "files", "live"],
      shortcut: "mod+b",
      run: () => ui().toggleActivity(),
    },
    {
      id: "file.activity.watch",
      title: "Watch a folder…",
      group: "File",
      hint: "Surface agent Markdown",
      keywords: ["watch", "folder", "activity", "agent", "monitor", "directory"],
      run: () => pickAndWatchFolder(),
    },

    // ── Outline ───────────────────────────────────────────────────────────
    {
      id: "view.outline.toggle",
      title: "Toggle Outline",
      group: "View",
      hint: "Document table of contents",
      keywords: ["outline", "toc", "table of contents", "headings", "navigate"],
      shortcut: "mod+shift+o",
      when: () => useDocumentStore.getState().path != null,
      run: () => ui().toggleOutline(),
    },

    // ── EXTENSION POINT ──────────────────────────────────────────────────
    // Future features append their commands here (or push onto this array
    // from their own module re-exported into getCommands). Planned:
    //   • New Tab        — "mod+t"
    //   • Toggle Activity— "mod+shift+a"
    // Each should carry a `when()` predicate and (optionally) a `shortcut`.

    // ── Diff hunk shortcuts ───────────────────────────────────────────────
    {
      id: "diff.hunk.apply",
      title: "Apply focused diff hunk",
      group: "Edit",
      hint: "Patches the hunk under keyboard focus (Alt+Y when hunk is focused)",
      keywords: ["diff", "hunk", "apply", "patch"],
      // No global shortcut — Alt+Y is handled locally in DiffBlock.tsx so it
      // only fires when a .diff-hunk element is focused, preventing conflicts.
      when: hasDoc,
      run: () => {
        // Trigger the Apply button on whichever .diff-hunk has focus or contains
        // the active element — mirrors the Alt+Y handler in DiffBlock.tsx.
        const focused = document.activeElement;
        const hunk = focused?.closest<HTMLElement>(".diff-hunk");
        if (hunk) {
          const btn = hunk.querySelector<HTMLButtonElement>(
            ".diff-apply-btn:not(:disabled)",
          );
          btn?.click();
        }
      },
    },
    {
      id: "diff.hunk.reject",
      title: "Reject focused diff hunk",
      group: "Edit",
      hint: "Discards the hunk under keyboard focus (Alt+N when hunk is focused)",
      keywords: ["diff", "hunk", "reject", "discard"],
      // No global shortcut — Alt+N is handled locally in DiffBlock.tsx.
      when: hasDoc,
      run: () => {
        const focused = document.activeElement;
        const hunk = focused?.closest<HTMLElement>(".diff-hunk");
        if (hunk) {
          const btn = hunk.querySelector<HTMLButtonElement>(".diff-reject-btn");
          btn?.click();
        }
      },
    },

    // ── Edit ──────────────────────────────────────────────────────────────
    {
      id: "edit.insertTable",
      title: "Insert table…",
      group: "Edit",
      hint: "Insert a GFM table",
      keywords: ["table", "insert", "grid", "rows", "columns", "gfm"],
      shortcut: "mod+shift+t",
      when: hasDoc,
      run: async () => {
        const doc = useDocumentStore.getState();
        if (!doc.path) return;
        // Switch to source view for reliable cursor-based insertion.
        const rowsInput = window.prompt("Number of rows (data rows):", "3");
        if (rowsInput === null) return;
        const colsInput = window.prompt("Number of columns:", "3");
        if (colsInput === null) return;
        const rows = Math.max(1, Number.parseInt(rowsInput, 10) || 3);
        const cols = Math.max(1, Number.parseInt(colsInput, 10) || 3);
        const tableMarkdown = buildEmptyTable(rows, cols);
        // Append to the current content with surrounding newlines.
        const current = doc.content;
        const separator = current.endsWith("\n") ? "\n" : "\n\n";
        doc.setContent(`${current + separator + tableMarkdown}\n`);
        toast.success(`Inserted ${rows}×${cols} table`);
      },
    },
    {
      id: "edit.copyRichText",
      title: "Copy as rich text",
      group: "File",
      hint: "Formatted HTML + Markdown source",
      keywords: [
        "copy",
        "rich",
        "html",
        "clipboard",
        "formatted",
        "paste",
        "gmail",
        "slack",
      ],
      shortcut: "mod+shift+c",
      when: hasDoc,
      // Switches to read view + waits internally (like runExport) so it works
      // from any view.
      run: async () => (await richTextLib()).copyDocumentAsRichText(),
    },
    {
      id: "file.copyRichHtml",
      title: "Copy as Rich HTML",
      group: "File",
      hint: "Theme-aware HTML: paste into Slack, Gmail, Notion",
      keywords: [
        "copy",
        "rich",
        "html",
        "clipboard",
        "theme",
        "styled",
        "standalone",
        "paste",
        "gmail",
        "slack",
        "notion",
        "export",
        "copy rich",
      ],
      when: hasDoc,
      // copyAsRichText switches to read view + waits internally, so it works
      // from any view mode.
      run: async () => (await richTextLib()).copyAsRichText("auto"),
    },

    // ── Tabs ──────────────────────────────────────────────────────────────
    {
      id: "tab.next",
      title: "Next tab",
      group: "View",
      keywords: ["tab", "next", "switch", "document", "cycle"],
      shortcut: "mod+shift+]",
      when: () => doc().tabs.length >= 2,
      run: () => doc().nextTab(),
    },
    {
      id: "tab.prev",
      title: "Previous tab",
      group: "View",
      keywords: ["tab", "previous", "prev", "switch", "document", "cycle"],
      shortcut: "mod+shift+[",
      when: () => doc().tabs.length >= 2,
      run: () => doc().prevTab(),
    },
    {
      id: "tab.close",
      title: "Close tab",
      group: "View",
      keywords: ["tab", "close", "shut", "document"],
      shortcut: "mod+w",
      when: () => doc().tabs.length > 0,
      run: () => doc().close(),
    },
  ];

  return commands;
}

/**
 * Commands that bind a global keyboard shortcut. Used by App.tsx to drive the
 * single keydown handler. The command palette toggle is included so ⌘K works
 * even while the palette is closed.
 */
export function getShortcutCommands(): Command[] {
  return getCommands().filter((c) => c.shortcut);
}
