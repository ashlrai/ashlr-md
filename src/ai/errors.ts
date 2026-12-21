// Provider error mapping: turns the raw text a provider fails with
// ("Anthropic error 401 Unauthorized: {json}", "Ollama request failed: ...",
// "Hosted provider: invalid or expired token (401)") into a plain message that
// names the next step. The raw text is kept as `detail` so the UI can show it
// as a secondary, collapsed line.
//
// Shared by every AI surface: the sidebar chat and quick actions, the
// selection popover, and the editors' inline transforms.

import { isMacPlatform } from "../lib/platform";

/** True when `err` is a cancelled request: an AbortError, or the bridge's "Aborted" message. */
export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.message === "Aborted") ||
    (typeof err === "string" && err === "Aborted") ||
    (err instanceof DOMException && err.name === "AbortError")
  );
}

export interface AIErrorInfo {
  /** One or two plain sentences: what went wrong and what to do next. */
  message: string;
  /** A shell command the next step needs, shown as code (e.g. `ollama serve`). */
  command?: string;
  /** The provider's raw error text, for the secondary "Details" line. */
  detail: string;
  /**
   * A failure a retry cannot fix: `key` when the key or token is missing or
   * refused (replace it in Preferences), `credit` when the account is out of
   * credit (add credit in the Anthropic Console), `config` when a setting
   * (an environment variable, ~/.ashlr/config.json, the chosen model) has to
   * change first, as the message says.
   */
  setup?: "key" | "credit" | "config";
}

/** Where an Anthropic account adds credit, for an out-of-credit failure. */
export const ANTHROPIC_BILLING_URL = "https://console.anthropic.com/settings/billing";

/**
 * What every AI surface says when no provider is found: the editors' inline
 * AI and the selection popover alike.
 */
export const NO_PROVIDER_MESSAGE = "No AI provider. Set one up in the AI sidebar.";

/**
 * What the selection popover leaves in the AI sidebar when no provider is
 * found. The popover opens the sidebar, which then shows its setup panel
 * with this message on top (AISidebar's SetupNudge), so it points at the
 * panel's options instead of at "the AI sidebar" the user is already in.
 */
export const NO_PROVIDER_RUN_MESSAGE =
  "No AI provider was found, so this did not run. Set one up here, then select the text and try again.";

/**
 * What the change banner's "Explain changes" leaves in the AI sidebar when
 * no provider is found. Like NO_PROVIDER_RUN_MESSAGE it is shown on top of
 * the sidebar's setup panel, whose options say how to get a provider here.
 */
export const NO_PROVIDER_EXPLAIN_MESSAGE =
  "No AI provider was found, so the changes were not explained. Set one up here, then click Explain changes again.";

/**
 * How to get an AI provider, true for the platform: the on-device model
 * exists only on a Mac (Apple Silicon, macOS 26 or later, Apple Intelligence
 * on), so Windows and Linux are pointed at Ollama or a key. The README's
 * quick start says the same (docFacts.test.ts holds the two together).
 */
export function noProviderSetupHint(mac: boolean = isMacPlatform()): string {
  return mac
    ? "On a Mac with Apple Silicon and macOS 26 or later, turn on Apple Intelligence in System Settings, then restart Ashlr MD. Or install Ollama, or add an Anthropic API key in Preferences."
    : "Install Ollama for free local AI, or add an Anthropic API key in Preferences.";
}

/** The no-op provider's answer: no provider, and how to get one here. */
export function noProviderAnswer(mac: boolean = isMacPlatform()): string {
  return `No AI provider is available. ${noProviderSetupHint(mac)}`;
}

const NETWORK =
  /error sending request|failed to fetch|networkerror|network error|connection (refused|reset|closed)|dns error|could not resolve|stream read error|load failed/i;
const TIMEOUT = /timed out|timeout/i;

function rawText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

function statusOf(raw: string): number | null {
  const m =
    /^(?:Anthropic|Ollama|Local model) error (\d{3})\b/.exec(raw) ??
    /request failed with status (\d{3})\b/.exec(raw) ??
    /\((\d{3})\)\s*$/.exec(raw);
  return m ? Number(m[1]) : null;
}

/** The `error.message` of an Anthropic JSON error body in `raw`, if any. */
function anthropicReason(raw: string): string | null {
  const idx = raw.indexOf("{");
  if (idx < 0) return null;
  try {
    const msg = (JSON.parse(raw.slice(idx)) as { error?: { message?: unknown } }).error
      ?.message;
    // Without its closing period: the reason is quoted mid-sentence, and
    // "...for this model.. Change what it names" read as a typo.
    const reason = typeof msg === "string" ? msg.replace(/[.\s]+$/, "").trim() : "";
    return reason || null;
  } catch {
    return null;
  }
}

/**
 * Map a provider failure to a plain message with a next step. Never throws;
 * anything unrecognised gets a generic message with the raw text as detail.
 */
export function describeAIError(err: unknown): AIErrorInfo {
  const detail = rawText(err).trim();
  const raw = detail;
  const status = statusOf(raw);

  // ---- Refused before sending -------------------------------------------
  // The backend refuses a request a setting forbids before anything is sent
  // (offline mode, OLLAMA_HOST or ANTHROPIC_BASE_URL refused, an unusable
  // ANTHROPIC_API_KEY). Those messages already name the setting and the fix;
  // they used to be replaced by "The AI request failed. Wait a moment, then
  // retry", and "OLLAMA_HOST refused" read as Ollama not running. A retry
  // fails the same way, so none is offered.
  if (/^Offline mode\b.*cloud AI is disabled/.test(raw)) {
    return {
      message:
        "Offline mode is on (localInference.offline in ~/.ashlr/config.json), so cloud AI is off and nothing was sent. Use Ollama or a local model, or set offline to false, then send again.",
      detail,
      setup: "config",
    };
  }
  if (/No request was sent\./.test(raw)) {
    return { message: raw, detail, setup: "config" };
  }

  // ---- localInference (~/.ashlr/config.json) -----------------------------
  if (/^(?:Local model:\s*)?localInference is not configured/i.test(raw)) {
    return {
      message:
        "No local model server is set up in ~/.ashlr/config.json. The command below finds Ollama or oMLX and prints the localInference block to add.",
      command: "mdopener-mcp setup --local",
      detail,
      setup: "config",
    };
  }
  if (/^localInference[.:]/.test(raw)) {
    return {
      message: `The localInference block in ~/.ashlr/config.json is invalid (${raw}), so it is not used. Fix it; the command below checks it.`,
      command: "mdopener-mcp doctor",
      detail,
      setup: "config",
    };
  }
  if (/^Local model/i.test(raw)) {
    if (status === 404 || /model .*not (found|loaded)/i.test(raw)) {
      return {
        message:
          "The local model server does not have the model in localInference.models.coder. Load or pull it on that server (set OLLAMA_HOST if localInference.baseUrl uses a non-default Ollama endpoint), or update localInference.models.coder; the command below prints setup steps.",
        command: "mdopener-mcp setup --local",
        detail,
        setup: "config",
      };
    }
    return {
      message:
        status === null
          ? "The local model server in ~/.ashlr/config.json is not answering. Start it, then retry; the command below checks it."
          : `The local model server failed to answer (HTTP ${status}). Check it with the command below, then retry.`,
      command: "mdopener-mcp doctor",
      detail,
    };
  }

  // ---- Ollama (local) ----------------------------------------------------
  if (/^Ollama/i.test(raw)) {
    if (/^Ollama (request failed|not reachable)/i.test(raw) || NETWORK.test(raw)) {
      return {
        message:
          "Ollama is not running. Start it (open the Ollama app, or run the command below), then retry.",
        command: "ollama serve",
        detail,
      };
    }
    if (status === 404 || /model .*not found|no model detected/i.test(raw)) {
      // Name the model Ollama asked for (`model "qwen2.5" not found`), so
      // the command pulls the one that is missing. Only accept safe tag chars.
      const model = /model \\?"([a-zA-Z0-9._:/-]+)\\?" not found/i.exec(raw)?.[1];
      return {
        message: model
          ? `Ollama does not have the model ${model}. Pull it, then retry.`
          : "Ollama has no model to answer with. Pull one, then retry.",
        command: `ollama pull ${model ?? "llama3.2"}`,
        detail,
      };
    }
    return {
      message: "Ollama could not answer. Check that it is running, then retry.",
      command: "ollama serve",
      detail,
    };
  }

  // ---- Anthropic (bring your own key) ------------------------------------
  if (/^Anthropic/i.test(raw)) {
    if (/no API key configured/i.test(raw)) {
      return {
        message:
          "No Anthropic API key is saved. Add one in Preferences, Anthropic API key.",
        detail,
        setup: "key",
      };
    }
    // The HTTP client could not be built (a bad proxy or TLS setting), so
    // nothing was sent and a retry fails the same way. This used to fall
    // through to "The AI request failed. Wait a moment, then retry."
    if (/^Anthropic client setup failed/i.test(raw)) {
      return {
        message:
          "Ashlr MD could not set up its connection to Anthropic, so nothing was sent. Check ANTHROPIC_BASE_URL and your proxy settings, then send again.",
        detail,
        setup: "config",
      };
    }
    if (
      status === 401 ||
      status === 403 ||
      /authentication_error|invalid x-api-key/i.test(raw)
    ) {
      return {
        message:
          "Anthropic rejected your API key: it is wrong, revoked or expired. Replace it in Preferences, Anthropic API key.",
        detail,
        setup: "key",
      };
    }
    if (status === 429 || /rate_limit_error/i.test(raw)) {
      return {
        message: "Anthropic is rate limiting your key. Wait a minute, then retry.",
        detail,
      };
    }
    if (/credit balance/i.test(raw)) {
      return {
        message:
          "Your Anthropic account is out of credit. Add credit in the Anthropic Console, then retry.",
        detail,
        setup: "credit",
      };
    }
    if (status === 529 || /overloaded_error/i.test(raw)) {
      return {
        message: "Anthropic is overloaded right now. Wait a moment, then retry.",
        detail,
      };
    }
    if (status !== null && status >= 500) {
      return {
        message: "Anthropic had a server error. Wait a moment, then retry.",
        detail,
      };
    }
    // A 4xx a retry cannot fix used to fall through to "Wait a moment, then
    // retry": an unavailable model, a prompt over the model's limit, or any
    // other request Anthropic refuses, which says why in its JSON body.
    if (status === 404 || /not_found_error/i.test(raw)) {
      const why = anthropicReason(raw);
      return {
        message: `Anthropic does not offer the requested model${why ? ` (${why})` : ""}. Check ANTHROPIC_BASE_URL if set, update Ashlr MD, or switch to Ollama.`,
        detail,
        setup: "config",
      };
    }
    if (/prompt is too long|too many tokens|context (length|window)/i.test(raw)) {
      return {
        message:
          "The request is too long for this model. Select less text, or turn off library scope, then send again.",
        detail,
        setup: "config",
      };
    }
    if (status !== null && status >= 400) {
      const why = anthropicReason(raw);
      return {
        message: why
          ? `Anthropic refused the request: ${why}. Change what it names, then send again.`
          : `Anthropic refused the request (HTTP ${status}). Check Details below, fix the setting or input, then send again.`,
        detail,
        setup: "config",
      };
    }
    if (/^Anthropic request failed/i.test(raw) || NETWORK.test(raw)) {
      return {
        message: TIMEOUT.test(raw)
          ? "Anthropic took too long to answer. Check your internet connection, then retry."
          : "Could not reach Anthropic. Check your internet connection, then retry.",
        detail,
      };
    }
  }

  // ---- Hosted (Ashlr MD Cloud) -------------------------------------------
  if (/^Hosted provider/i.test(raw)) {
    if (status === 401 || /invalid or expired token|no bearer token/i.test(raw)) {
      return {
        message:
          "Your Ashlr MD Cloud token is invalid or expired. Replace it in Preferences, Hosted AI.",
        detail,
        setup: "key",
      };
    }
    if (status === 403) {
      return {
        message:
          "Ashlr MD Cloud refused your token (HTTP 403): the account may not include hosted AI. Check the token in Preferences, Hosted AI, then send again.",
        detail,
        setup: "key",
      };
    }
    if (status === 429) {
      return {
        message: "Ashlr MD Cloud is rate limiting you. Wait a minute, then retry.",
        detail,
      };
    }
    if (status !== null && status >= 500) {
      return {
        message: "Ashlr MD Cloud had a server error. Wait a moment, then retry.",
        detail,
      };
    }
    if (status !== null && status >= 400) {
      return {
        message: `Ashlr MD Cloud refused the request (HTTP ${status}). Update Ashlr MD, or select less text, then send again.`,
        detail,
        setup: "config",
      };
    }
    if (/empty response body/i.test(raw)) {
      return {
        message: "Ashlr MD Cloud sent no answer. Wait a moment, then retry.",
        detail,
      };
    }
  }

  // ---- Apple Foundation Models (on-device) -------------------------------
  if (/Apple Foundation Models unavailable|mdopener-afm|afm sidecar/i.test(raw)) {
    // The sidecar names why it is unavailable; the fix depends on the reason.
    if (/not eligible/i.test(raw)) {
      return {
        message:
          "This Mac cannot run the on-device model. Pick another AI provider in the AI sidebar.",
        detail,
      };
    }
    if (/not (yet )?downloaded|not (downloaded or )?ready|modelNotReady/i.test(raw)) {
      return {
        message:
          "The on-device model is still downloading. Wait for it to finish in System Settings (Apple Intelligence & Siri), then restart Ashlr MD.",
        detail,
      };
    }
    return {
      message:
        "The on-device model is unavailable. Turn on Apple Intelligence in System Settings, then restart Ashlr MD.",
      detail,
    };
  }
  // A generation failure from the sidecar already carries its cause and the
  // next step in one line ("Apple Foundation Models: rate limited. Wait a
  // moment, then send again"), so it is shown as-is.
  if (/^Apple Foundation Models/i.test(raw)) {
    return { message: raw, detail };
  }

  // ---- Generic network failures (e.g. the hosted fetch) ------------------
  if (NETWORK.test(raw) || TIMEOUT.test(raw)) {
    return {
      message:
        "Could not reach the AI service. Check your internet connection, then retry.",
      detail,
    };
  }

  return { message: "The AI request failed. Wait a moment, then retry.", detail };
}

/** describeAIError as one line, for surfaces with room for a single message. */
export function aiErrorLine(err: unknown): string {
  const info = describeAIError(err);
  return info.command ? `${info.message} (${info.command})` : info.message;
}
