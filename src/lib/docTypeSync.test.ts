import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDocumentStore } from "../store/documentStore";
import { useUiStore } from "../store/uiStore";
import { DOC_TYPE_TYPING_DELAY_MS, startDocTypeSync } from "./docTypeSync";

const PLAN =
  "## Project plan\n\n## Goals\n\n## Timeline\n\n- [ ] one\n- [ ] two\n- [ ] three\n- [ ] four\n";

describe("startDocTypeSync", () => {
  let stop: (() => void) | undefined;
  beforeEach(() => {
    vi.useFakeTimers();
    useDocumentStore.setState({ content: "", path: null, activeId: null });
    useUiStore.setState({ currentDocType: "GENERIC" });
  });
  afterEach(() => {
    stop?.();
    vi.useRealTimers();
  });

  it("classifies the open document at start", () => {
    useDocumentStore.setState({ content: PLAN });
    stop = startDocTypeSync();
    expect(useUiStore.getState().currentDocType).toBe("PLAN");
  });

  it("classifies a different document at once", () => {
    stop = startDocTypeSync();
    useDocumentStore.setState({ content: PLAN, path: "/a.md", activeId: "a" });
    expect(useUiStore.getState().currentDocType).toBe("PLAN");
  });

  it("waits out typing, then classifies the latest text once", () => {
    useDocumentStore.setState({ content: "", path: "/a.md", activeId: "a" });
    stop = startDocTypeSync();
    useDocumentStore.getState().setContent("## Project");
    useDocumentStore.getState().setContent(PLAN);
    expect(useUiStore.getState().currentDocType).toBe("GENERIC");
    vi.advanceTimersByTime(DOC_TYPE_TYPING_DELAY_MS);
    expect(useUiStore.getState().currentDocType).toBe("PLAN");
  });

  it("does not classify when the text is unchanged", () => {
    useDocumentStore.setState({ content: PLAN, path: "/a.md", activeId: "a" });
    stop = startDocTypeSync();
    useUiStore.setState({ currentDocType: "SPEC" });
    useDocumentStore.setState({ isLoading: true });
    vi.advanceTimersByTime(DOC_TYPE_TYPING_DELAY_MS * 2);
    expect(useUiStore.getState().currentDocType).toBe("SPEC");
  });

  it("stops cleanly: a pending classify does not run after stop", () => {
    useDocumentStore.setState({ content: "", path: "/a.md", activeId: "a" });
    stop = startDocTypeSync();
    useDocumentStore.getState().setContent(PLAN);
    stop();
    stop = undefined;
    vi.advanceTimersByTime(DOC_TYPE_TYPING_DELAY_MS);
    expect(useUiStore.getState().currentDocType).toBe("GENERIC");
  });
});
