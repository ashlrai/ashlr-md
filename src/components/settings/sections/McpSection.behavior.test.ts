/**
 * The "AI agents (MCP)" section of Preferences is how a user connects Ashlr MD
 * to a coding agent: three one-click Connect buttons gated on what was
 * detected on the machine, an always-available auto-open hook install, and a
 * manual setup command with a Copy button. McpSection.test.ts pins the
 * wording of the not-detected reasons; these tests mount the component and
 * exercise the behavior around them.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const detection = vi.hoisted(() => ({
  claude: true,
  codex: true,
  cursor: true,
  fails: false,
}));
const connected = vi.hoisted(() => ({ fails: false }));

const invokeMock = vi.fn(async (cmd: string) => {
  if (cmd === "detect_agent_clis") {
    if (detection.fails) throw new Error("detection unavailable");
    return {
      claude: detection.claude,
      codex: detection.codex,
      cursor: detection.cursor,
    };
  }
  if (cmd === "mcp_command_string") return "claude mcp add ashlr-md /test/mdopener-mcp";
  if (connected.fails) throw new Error(`could not run ${cmd}`);
  return `ok: ${cmd}`;
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...(args as [string])),
}));

import { clipboardError } from "../../../lib/errorText";
import { useToastStore } from "../../../store/toastStore";
import { McpSection, NOT_DETECTED } from "./McpSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function button(label: string | RegExp): HTMLButtonElement {
  const btn = [...host.querySelectorAll("button")].find((b) =>
    typeof label === "string"
      ? b.textContent?.trim() === label
      : label.test(b.textContent ?? ""),
  );
  expect(btn, `button "${label}"`).toBeDefined();
  return btn!;
}

function result(kind: "ok" | "error"): HTMLElement | null {
  return host.querySelector(`.settings-result-${kind}`);
}

beforeEach(() => {
  detection.claude = true;
  detection.codex = true;
  detection.cursor = true;
  detection.fails = false;
  connected.fails = false;
  invokeMock.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function render() {
  await act(async () => root.render(createElement(McpSection)));
}

describe("Preferences: AI agents (MCP)", () => {
  it("enables a Connect button only when the tool was detected", async () => {
    detection.cursor = false;
    await render();
    expect(button("Connect to Claude Code").disabled).toBe(false);
    expect(button("Connect to Codex").disabled).toBe(false);
    const cursor = button("Connect to Cursor");
    expect(cursor.disabled).toBe(true);
    expect(cursor.title).toBe(NOT_DETECTED.cursor);
    // The reason is also a visible note, not only a tooltip.
    expect(host.textContent).toContain(NOT_DETECTED.cursor);
    expect(host.textContent).not.toContain(NOT_DETECTED.claude);
  });

  it("treats a failed detection as nothing installed", async () => {
    detection.fails = true;
    await render();
    for (const label of [
      "Connect to Claude Code",
      "Connect to Cursor",
      "Connect to Codex",
    ]) {
      expect(button(label).disabled).toBe(true);
    }
    for (const reason of Object.values(NOT_DETECTED)) {
      expect(host.textContent).toContain(reason);
    }
  });

  it("connects with one click and shows what the agent setup answered", async () => {
    await render();
    await act(async () => button("Connect to Claude Code").click());
    expect(invokeMock).toHaveBeenCalledWith("connect_claude_code");
    expect(result("ok")?.textContent).toBe("ok: connect_claude_code");
  });

  it("reports a failed connect instead of pretending it worked", async () => {
    connected.fails = true;
    await render();
    await act(async () => button("Connect to Codex").click());
    expect(invokeMock).toHaveBeenCalledWith("connect_codex");
    expect(result("error")?.textContent).toContain("could not run connect_codex");
  });

  it("offers the auto-open hook install regardless of detection", async () => {
    detection.claude = false;
    detection.cursor = false;
    detection.codex = false;
    await render();
    const hook = button("Auto-open agent Markdown");
    expect(hook.disabled).toBe(false);
    await act(async () => hook.click());
    expect(invokeMock).toHaveBeenCalledWith("install_claude_hook");
    expect(result("ok")?.textContent).toBe("ok: install_claude_hook");
  });

  it("copies the manual setup command and says so, then resets", async () => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    vi.useFakeTimers();
    await render();
    const copy = button(/Copy/);
    await act(async () => copy.click());
    expect(write).toHaveBeenCalledWith("claude mcp add ashlr-md /test/mdopener-mcp");
    expect(copy.getAttribute("aria-label")).toBe("Copied!");
    expect(copy.textContent).toContain("Copied");

    await act(async () => {
      vi.advanceTimersByTime(2100);
    });
    expect(copy.getAttribute("aria-label")).toBe("Copy command");
  });

  it("stays a plain Copy button and says why when the clipboard refuses", async () => {
    useToastStore.setState({ toasts: [] });
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    await render();
    const copy = button(/Copy/);
    await act(async () => copy.click());
    expect(copy.getAttribute("aria-label")).toBe("Copy command");
    expect(result("error")).toBeNull();
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual([
      clipboardError(new Error("denied")),
    ]);
  });

  it("shows the manual command the app answered, not a guess", async () => {
    await render();
    expect(host.querySelector(".settings-mcp-command")?.textContent).toBe(
      "claude mcp add ashlr-md /test/mdopener-mcp",
    );
  });
});
