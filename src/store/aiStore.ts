// AI assistant Zustand store.
//
// Provider preferences persist to localStorage (zustand/persist), but the
// Anthropic API key does NOT — it lives in the OS keychain (see secrets.rs) and
// is loaded into memory at startup via `loadApiKey()`. This keeps the secret out
// of any XSS blast radius. A legacy plaintext key from an older build is
// migrated into the keychain (and stripped from localStorage) on first load.

import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { AIErrorInfo } from "../ai/errors";
import type { AICapabilities } from "../ai/types";
import { uniqueId } from "../lib/uniqueId";

/** Keychain account label for the Anthropic key (see secrets.rs `SERVICE`). */
const AI_KEY_ACCOUNT = "anthropic";

/** Keychain account label for the hosted bearer token. */
const HOSTED_TOKEN_ACCOUNT = "hosted";

/** Write/clear the key in the OS keychain. Returns whether it succeeded. */
async function persistKeyToKeychain(key: string | null): Promise<boolean> {
  try {
    if (key) await invoke("set_ai_key", { account: AI_KEY_ACCOUNT, key });
    else await invoke("delete_ai_key", { account: AI_KEY_ACCOUNT });
    return true;
  } catch {
    // Keychain unavailable (e.g. headless CI) — the key stays in memory only.
    return false;
  }
}

/** Read a legacy plaintext key from the old persisted blob WITHOUT removing it. */
function peekLegacyKey(): string | null {
  try {
    const raw = localStorage.getItem("mdopener-ai");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { state?: { apiKey?: unknown } };
    const legacy = parsed?.state?.apiKey;
    return typeof legacy === "string" && legacy.length > 0 ? legacy : null;
  } catch {
    return null;
  }
}

/** Strip the legacy plaintext key from localStorage (only after it's safe). */
function clearLegacyKey(): void {
  try {
    const raw = localStorage.getItem("mdopener-ai");
    if (!raw) return;
    const parsed = JSON.parse(raw) as { state?: { apiKey?: unknown } };
    if (parsed?.state && "apiKey" in parsed.state) {
      delete parsed.state.apiKey;
      localStorage.setItem("mdopener-ai", JSON.stringify(parsed));
    }
  } catch {
    // Malformed blob — nothing to clear.
  }
}

// ---------------------------------------------------------------------------
// Chat message type (extends AIMessage with UI metadata)
// ---------------------------------------------------------------------------

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  /** ISO timestamp for display */
  timestamp: number;
  /** true while the assistant is still streaming this message */
  streaming?: boolean;
  /** Set when the generation failed: a plain message plus the raw detail.
   *  Kept out of `content` so it is never sent back to the model. */
  error?: AIErrorInfo;
  /** Set when the user stopped the generation (Stop), with or without text. */
  stopped?: boolean;
}

// ---------------------------------------------------------------------------
// Store shape
// ---------------------------------------------------------------------------

interface AIState {
  /** Whether the AI sidebar is open */
  open: boolean;
  /** The resolved provider capabilities, null if not yet detected */
  provider: AICapabilities | null;
  /** The provider id string (e.g. "ollama", "anthropic", "noop") */
  providerId: string | null;
  /** Full chat transcript for the current session */
  messages: ChatMessage[];
  /** true while a generation is in flight */
  busy: boolean;
  /** Aborts the generation in flight, whichever surface started it (the
   *  sidebar or the selection popover), so the sidebar's Stop button stops
   *  either. Never persisted. */
  abortController: AbortController | null;
  /** Anthropic (or future provider) API key — held in memory only; the source
   *  of truth is the OS keychain. Loaded via `loadApiKey()` at startup. */
  apiKey: string | null;
  /** Hosted (Tier 3) bearer token — held in memory only; OS keychain is source
   *  of truth. Loaded via `loadHostedToken()` at startup. */
  hostedToken: string | null;
  /** Persisted user preference for which tier to use when multiple available */
  preferredTier: 0 | 1 | 2 | 3 | null;
  /** When true, chat answers are grounded in the user's whole Markdown library. */
  libraryScope: boolean;
  setLibraryScope: (v: boolean) => void;

  // Actions
  toggle(): void;
  open_(): void;
  close(): void;
  setProvider(id: string, caps: AICapabilities): void;
  clearProvider(): void;
  pushMessage(msg: Omit<ChatMessage, "id" | "timestamp">): ChatMessage;
  updateLastAssistantMessage(delta: string): void;
  finalizeLastAssistantMessage(): void;
  /** Attach a mapped provider error to the last streaming assistant message. */
  failLastAssistantMessage(error: AIErrorInfo): void;
  /** Mark the last streaming assistant message as stopped by the user. */
  stopLastAssistantMessage(): void;
  /** Before a retry: remove the last message if it is a failed assistant turn,
   *  so the retry replaces it instead of stacking a second attempt. */
  dropFailedAssistantMessage(): void;
  clearMessages(): void;
  setBusy(busy: boolean): void;
  setAbortController(controller: AbortController | null): void;
  setApiKey(key: string | null): void;
  /** Load the key from the OS keychain (migrating any legacy plaintext key). */
  loadApiKey(): Promise<void>;
  setHostedToken(token: string | null): void;
  /** Load the hosted bearer token from the OS keychain at startup. */
  loadHostedToken(): Promise<void>;
  setPreferredTier(tier: 0 | 1 | 2 | 3 | null): void;
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

function makeId(): string {
  return uniqueId("", 6);
}

export const useAIStore = create<AIState>()(
  persist(
    (set) => ({
      open: false,
      provider: null,
      providerId: null,
      messages: [],
      busy: false,
      abortController: null,
      apiKey: null,
      hostedToken: null,
      preferredTier: null,
      libraryScope: false,

      toggle() {
        set((s) => ({ open: !s.open }));
      },

      open_() {
        set({ open: true });
      },

      close() {
        set({ open: false });
      },

      setProvider(id, caps) {
        set({ providerId: id, provider: caps });
      },

      clearProvider() {
        set({ providerId: null, provider: null });
      },

      pushMessage(partial) {
        const msg: ChatMessage = {
          id: makeId(),
          timestamp: Date.now(),
          ...partial,
        };
        set((s) => ({ messages: [...s.messages, msg] }));
        return msg;
      },

      /** Append a streaming delta to the last assistant message in place. */
      updateLastAssistantMessage(delta) {
        set((s) => {
          const msgs = [...s.messages];
          // Find last assistant message that is still streaming.
          for (let i = msgs.length - 1; i >= 0; i--) {
            if (msgs[i].role === "assistant" && msgs[i].streaming) {
              msgs[i] = { ...msgs[i], content: msgs[i].content + delta };
              return { messages: msgs };
            }
          }
          // No streaming message found — create one (shouldn't normally happen).
          msgs.push({
            id: makeId(),
            role: "assistant",
            content: delta,
            timestamp: Date.now(),
            streaming: true,
          });
          return { messages: msgs };
        });
      },

      /** Mark the last streaming assistant message as complete. */
      finalizeLastAssistantMessage() {
        set((s) => {
          const msgs = [...s.messages];
          for (let i = msgs.length - 1; i >= 0; i--) {
            if (msgs[i].role === "assistant" && msgs[i].streaming) {
              msgs[i] = { ...msgs[i], streaming: false };
              return { messages: msgs };
            }
          }
          return {};
        });
      },

      failLastAssistantMessage(error) {
        set((s) => {
          const msgs = [...s.messages];
          for (let i = msgs.length - 1; i >= 0; i--) {
            if (msgs[i].role === "assistant" && msgs[i].streaming) {
              msgs[i] = { ...msgs[i], error };
              return { messages: msgs };
            }
          }
          return {};
        });
      },

      stopLastAssistantMessage() {
        set((s) => {
          const msgs = [...s.messages];
          for (let i = msgs.length - 1; i >= 0; i--) {
            if (msgs[i].role === "assistant" && msgs[i].streaming) {
              msgs[i] = { ...msgs[i], stopped: true };
              return { messages: msgs };
            }
          }
          return {};
        });
      },

      dropFailedAssistantMessage() {
        set((s) => {
          const last = s.messages.at(-1);
          if (last?.role !== "assistant" || !last.error) return {};
          return { messages: s.messages.slice(0, -1) };
        });
      },

      clearMessages() {
        set({ messages: [] });
      },

      setBusy(busy) {
        set({ busy });
      },

      setAbortController(abortController) {
        set({ abortController });
      },

      setApiKey(key) {
        // The user's choice replaces a legacy key still waiting to migrate.
        clearLegacyKey();
        set({ apiKey: key });
        // Source of truth is the keychain, never localStorage.
        void persistKeyToKeychain(key);
      },

      async loadApiKey() {
        // Migrate a legacy plaintext key first. Only scrub it from localStorage
        // AFTER it is confirmed written to the keychain, so a keychain failure
        // can never lose the user's key.
        const legacy = peekLegacyKey();
        if (legacy) {
          set({ apiKey: legacy });
          const ok = await persistKeyToKeychain(legacy);
          if (ok) clearLegacyKey();
          return;
        }
        try {
          const key = await invoke<string | null>("get_ai_key", {
            account: AI_KEY_ACCOUNT,
          });
          if (key) set({ apiKey: key });
        } catch {
          // Keychain unavailable — tier-2 detection just won't auto-resolve.
        }
      },

      setHostedToken(token) {
        set({ hostedToken: token });
        // Persist to / remove from the OS keychain (same pattern as apiKey).
        if (token) {
          void invoke("set_ai_key", {
            account: HOSTED_TOKEN_ACCOUNT,
            key: token,
          }).catch(() => {});
        } else {
          void invoke("delete_ai_key", { account: HOSTED_TOKEN_ACCOUNT }).catch(
            () => {},
          );
        }
      },

      async loadHostedToken() {
        try {
          const token = await invoke<string | null>("get_ai_key", {
            account: HOSTED_TOKEN_ACCOUNT,
          });
          if (token) set({ hostedToken: token });
        } catch {
          // Keychain unavailable — tier-3 detection won't auto-resolve.
        }
      },

      setPreferredTier(tier) {
        set({ preferredTier: tier });
      },

      setLibraryScope(libraryScope) {
        set({ libraryScope });
      },
    }),
    {
      name: "mdopener-ai",
      // Only persist non-secret preferences. The API key is NEVER written here —
      // it lives in the OS keychain (see secrets.rs / loadApiKey).
      //
      // The one exception is a legacy plaintext key an older build left in this
      // blob: it is carried over, as found, until `loadApiKey` has it in the
      // keychain. Every change rewrites the blob, which used to drop that key
      // on the first write (the migration's own included), so a keychain that
      // refused it lost the only copy.
      partialize: (s) => {
        const legacy = peekLegacyKey();
        return {
          preferredTier: s.preferredTier,
          libraryScope: s.libraryScope,
          ...(legacy ? { apiKey: legacy } : {}),
        };
      },
    },
  ),
);
