/**
 * activationStore.ts — local-only activation instrumentation + gating.
 *
 * Tracks the early events that predict retention so the first-run UX can guide
 * (gently) toward the activation moment, and so one-time nudges (the
 * "watch this folder" prompt) fire once.
 *
 * The primary activation event is WATCHING A FOLDER — the moment Ashlr becomes
 * "where my agent's markdown lands". Everything here is on-device; no telemetry.
 */

import { create } from "zustand";
import { persist } from "zustand/middleware";

interface ActivationState {
  firstRunAt: number | null;
  /** Set when the user first watches a folder (the activation moment). */
  activatedAt: number | null;
  /** Epoch ms of the previous launch — drives the "while you were away" digest. */
  lastSeenAt: number | null;
  /** The inline "watch this folder" nudge was dismissed. */
  agentPromptDismissed: boolean;

  markFirstRun: () => void;
  markActivated: () => void;
  /** Record this launch; returns the PREVIOUS lastSeenAt (for the away-digest). */
  touchLastSeen: () => number | null;
  dismissAgentPrompt: () => void;
}

export const useActivationStore = create<ActivationState>()(
  persist(
    (set, get) => ({
      firstRunAt: null,
      activatedAt: null,
      lastSeenAt: null,
      agentPromptDismissed: false,

      markFirstRun: () => {
        if (get().firstRunAt == null) set({ firstRunAt: Date.now() });
      },
      markActivated: () =>
        set((s) => ({
          activatedAt: s.activatedAt ?? Date.now(),
        })),
      touchLastSeen: () => {
        const prev = get().lastSeenAt;
        set({ lastSeenAt: Date.now() });
        return prev;
      },
      dismissAgentPrompt: () => set({ agentPromptDismissed: true }),
    }),
    { name: "mdopener-activation" },
  ),
);
