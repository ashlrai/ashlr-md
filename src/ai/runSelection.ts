/**
 * runSelectionTurn — one sidebar chat turn as the selection popover and the
 * external-change banner run it.
 *
 * Pushes a streaming assistant message and streams `messages` through
 * `provider` into it. The turn is registered in the AI store so the sidebar's
 * Stop button aborts it: an abort marks the message stopped (not failed), a
 * provider failure records the described error on it. `busy` and the abort
 * controller are always cleared afterwards.
 *
 * Lives outside `registry.ts` so a test mocking that module still intercepts
 * the `runSelectionAction` call made here.
 */

import { useAIStore } from "../store/aiStore";
import { describeAIError, isAbortError } from "./errors";
import { runSelectionAction } from "./registry";
import type { AIMessage, AIProvider } from "./types";

export async function runSelectionTurn(
  provider: AIProvider,
  messages: AIMessage[],
): Promise<void> {
  const store = useAIStore.getState();
  store.pushMessage({ role: "assistant", content: "", streaming: true });
  store.setBusy(true);

  const controller = new AbortController();
  store.setAbortController(controller);

  try {
    await runSelectionAction(
      provider,
      messages,
      (delta) => useAIStore.getState().updateLastAssistantMessage(delta),
      controller.signal,
    );
  } catch (e) {
    if (isAbortError(e)) store.stopLastAssistantMessage();
    else store.failLastAssistantMessage(describeAIError(e));
  } finally {
    store.finalizeLastAssistantMessage();
    store.setBusy(false);
    store.setAbortController(null);
  }
}
