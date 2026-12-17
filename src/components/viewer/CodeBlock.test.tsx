/**
 * A `run_shell` rejection shows as the code block's output. The raw OS words
 * ("Permission denied (os error 13)") used to be the whole output; errorText
 * now says why in plain words and what to do next.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("../../lib/shiki", () => ({
  highlightCode: vi.fn(async (code: string) => `<pre>${code}</pre>`),
}));

import { highlightCode } from "../../lib/shiki";
import { CodeBlock } from "./CodeBlock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("CodeBlock", () => {
  let root: Root;
  const host = document.createElement("div");

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("requires a fresh confirmation when a displayed command changes", async () => {
    document.body.appendChild(host);
    root = createRoot(host);
    const render = (code: string) =>
      act(async () => root.render(createElement(CodeBlock, { code, lang: "bash" })));
    await render("echo first");
    await act(async () => host.querySelector<HTMLButtonElement>(".run-btn")!.click());
    expect(host.querySelector(".run-confirm")).not.toBeNull();

    // The document can update before highlighting the replacement has finished.
    let finish!: (html: string) => void;
    vi.mocked(highlightCode).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await render("echo second");
    expect(host.querySelector(".run-confirm")).toBeNull();
    expect(host.querySelector("pre")?.textContent).toBe("echo second");
    await act(async () => finish("<pre>echo second</pre>"));
    await act(async () => host.querySelector<HTMLButtonElement>(".run-btn")!.click());
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".run-confirm-yes")!.click(),
    );
    expect(invokeMock).toHaveBeenLastCalledWith("run_shell", { cmd: "echo second" });
  });

  it("shows a rejected run as a plain reason and a next step", async () => {
    invokeMock.mockRejectedValue(
      "Could not start the `sh` shell to run the command: Permission denied (os error 13)",
    );
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root.render(createElement(CodeBlock, { code: "echo hi", lang: "bash" })),
    );

    // Run is gated behind an inline confirmation, same as the app.
    const run = host.querySelector<HTMLButtonElement>(".run-btn");
    expect(run).not.toBeNull();
    await act(async () => run!.click());
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".run-confirm-yes")!.click(),
    );
    await act(async () => {
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    });

    expect(invokeMock).toHaveBeenCalledWith("run_shell", { cmd: "echo hi" });
    const output = host.querySelector(".code-output--error");
    expect(output?.textContent).toContain("you do not have permission");
    expect(output?.textContent).toContain("chmod");
  });
});
