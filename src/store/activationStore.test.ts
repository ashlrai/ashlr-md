import { beforeEach, describe, expect, it } from "vitest";
import { useActivationStore } from "./activationStore";

function reset() {
  useActivationStore.setState({
    firstRunAt: null,
    activatedAt: null,
    lastSeenAt: null,
    agentPromptDismissed: false,
  });
}

describe("activationStore", () => {
  beforeEach(reset);

  it("markActivated sets activatedAt once (idempotent)", () => {
    const s = useActivationStore.getState();
    s.markActivated();
    const first = useActivationStore.getState().activatedAt;
    expect(first).not.toBeNull();
    s.markActivated();
    expect(useActivationStore.getState().activatedAt).toBe(first); // unchanged
  });

  it("touchLastSeen returns the PRIOR value then records now (drives the digest)", () => {
    expect(useActivationStore.getState().touchLastSeen()).toBeNull(); // first launch
    const recorded = useActivationStore.getState().lastSeenAt;
    expect(recorded).not.toBeNull();
    // Second launch sees the prior timestamp.
    expect(useActivationStore.getState().touchLastSeen()).toBe(recorded);
  });

  it("dismissAgentPrompt flips the gate", () => {
    expect(useActivationStore.getState().agentPromptDismissed).toBe(false);
    useActivationStore.getState().dismissAgentPrompt();
    expect(useActivationStore.getState().agentPromptDismissed).toBe(true);
  });
});
