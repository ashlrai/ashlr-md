// Provider errors reached the AI sidebar, the selection popover and the
// editors as raw text ("Anthropic error 401 Unauthorized: {json}", "Ollama
// request failed: ..."). describeAIError maps them to a plain next step and
// keeps the raw text as the secondary detail.
import { describe, expect, it } from "vitest";
import {
  aiErrorLine,
  describeAIError,
  isAbortError,
  noProviderAnswer,
  noProviderSetupHint,
} from "./errors";

const ANTHROPIC_401 =
  'Anthropic error 401 Unauthorized: {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}';

describe("describeAIError", () => {
  it("a rejected Anthropic key says to replace it in Preferences", () => {
    const info = describeAIError(new Error(ANTHROPIC_401));
    expect(info.message).toContain("rejected your API key");
    expect(info.message).toContain("Preferences, Anthropic API key");
    expect(info.message).not.toContain("{");
    expect(info.detail).toBe(ANTHROPIC_401);
  });

  it("Ollama not running names the start command", () => {
    const raw =
      "Ollama request failed: error sending request for url (http://localhost:11434/api/chat)";
    const info = describeAIError(new Error(raw));
    expect(info.message).toContain("Ollama is not running");
    expect(info.command).toBe("ollama serve");
    expect(info.detail).toBe(raw);
    expect(aiErrorLine(new Error(raw))).toContain("(ollama serve)");
  });

  it("a missing Ollama model names the pull command", () => {
    const info = describeAIError(
      new Error(
        'Ollama error 404 Not Found: {"error":"model \\"llama3.2\\" not found"}',
      ),
    );
    expect(info.command).toBe("ollama pull llama3.2");
  });

  it("an expired hosted token says to replace it", () => {
    const info = describeAIError(
      new Error("Hosted provider: invalid or expired token (401)"),
    );
    expect(info.message).toContain("invalid or expired");
    expect(info.message).toContain("Preferences, Hosted AI");
  });

  it("rate limits say to wait", () => {
    expect(
      describeAIError(new Error("Anthropic error 429 Too Many Requests: {}")).message,
    ).toContain("rate limiting");
    expect(
      describeAIError(new Error("Hosted provider: request failed with status 429"))
        .message,
    ).toContain("rate limiting");
    expect(
      describeAIError(
        new Error(
          'Anthropic stream error: {"type":"error","error":{"type":"rate_limit_error"}}',
        ),
      ).message,
    ).toContain("rate limiting");
  });

  it("network failures say to check the connection", () => {
    expect(
      describeAIError(
        new Error(
          "Anthropic request failed: error sending request for url (https://api.anthropic.com/v1/messages)",
        ),
      ).message,
    ).toContain("Check your internet connection");
    expect(describeAIError(new TypeError("Failed to fetch")).message).toContain(
      "Check your internet connection",
    );
  });

  it("anything else keeps the raw text as detail behind a plain message", () => {
    const info = describeAIError("something odd");
    expect(info.message).toBe("The AI request failed. Wait a moment, then retry.");
    expect(info.detail).toBe("something odd");
  });

  it("uses a helpful fallback for an error with an empty message", () => {
    const error = new Error("");
    const info = describeAIError(error);
    expect(info.message).toBe("The AI request failed. Wait a moment, then retry.");
    expect(info.detail).toBe("");
    expect(aiErrorLine(error)).toBe(info.message);
  });

  it("handles an unknown error value with a useful fallback", () => {
    const error: unknown = { reason: "unexpected failure" };
    const info = describeAIError(error);
    expect(info.message).toBe("The AI request failed. Wait a moment, then retry.");
    expect(info.detail).toBe('{"reason":"unexpected failure"}');
    expect(aiErrorLine(error)).toBe(info.message);
  });

  it("names the missing Ollama model in the pull command", () => {
    const info = describeAIError(
      new Error(
        'Ollama error 404 Not Found: {"error":"model \\"qwen2.5\\" not found, try pulling it first"}',
      ),
    );
    expect(info.message).toContain("qwen2.5");
    expect(info.command).toBe("ollama pull qwen2.5");
  });

  it("falls back to default pull command when model name has unsafe characters", () => {
    const info = describeAIError(
      new Error('Ollama error 404 Not Found: {"error":"model \\"$(id)\\" not found"}'),
    );
    expect(info.command).toBe("ollama pull llama3.2");
  });

  it("an unreachable Ollama at detection says it is not running", () => {
    const info = describeAIError("Ollama not reachable");
    expect(info.message).toContain("Ollama is not running");
    expect(info.command).toBe("ollama serve");
  });

  // Messages the backend already makes actionable, refusing before any
  // request is sent: they used to become "Wait a moment, then retry".
  it.each([
    "OLLAMA_HOST refused (remote-not-allowed): a non-loopback Ollama needs localInference.allowRemote true in ~/.ashlr/config.json and https. No request was sent.",
    "ANTHROPIC_BASE_URL refused: it is not a valid URL. No request was sent. Unset it to use https://api.anthropic.com.",
    "ASHLR_MD_ANTHROPIC_KEY_FROM_ENV=1 but ANTHROPIC_API_KEY is not set. No request was sent.",
    "Offline mode (localInference.offline): host refused (remote-not-allowed). No request was sent.",
  ])("shows a refusal that names its fix as is, with no retry: %s", (raw) => {
    const info = describeAIError(new Error(raw));
    expect(info.message).toBe(raw);
    expect(info.setup).toBe("config");
    expect(info.message).not.toContain("Ollama is not running");
  });

  it("offline mode says cloud AI is off and how to turn it back on", () => {
    const info = describeAIError(
      "Offline mode (localInference.offline in ~/.ashlr/config.json): cloud AI is disabled. No request was sent.",
    );
    expect(info.message).toContain("Offline mode is on");
    expect(info.message).toContain("set offline to false");
    expect(info.setup).toBe("config");
  });

  it("a missing localInference block names the setup command", () => {
    for (const raw of [
      "localInference is not configured in ~/.ashlr/config.json",
      // The exact string ai.rs emits today (its prefix is what maps).
      "localInference is not configured in ~/.ashlr/config.json. Run `mdopener-mcp setup --local` to add it, or pick another provider in the AI sidebar.",
      "Local model: localInference is not configured",
    ]) {
      const info = describeAIError(raw);
      expect(info.command).toBe("mdopener-mcp setup --local");
      expect(info.setup).toBe("config");
    }
  });

  it("an invalid localInference block names the field and the doctor", () => {
    const info = describeAIError("localInference.baseUrl: remote-requires-https");
    expect(info.message).toContain("localInference.baseUrl: remote-requires-https");
    expect(info.message).toContain("is invalid");
    expect(info.command).toBe("mdopener-mcp doctor");
    expect(info.setup).toBe("config");
  });

  it("a local model server that does not answer names the doctor", () => {
    const info = describeAIError(
      "Local model request failed: error sending request: connection refused",
    );
    expect(info.message).toContain("is not answering");
    expect(info.command).toBe("mdopener-mcp doctor");
    expect(info.setup).toBeUndefined();
  });

  it("a local model server without the model names setup --local and qualifies custom endpoints", () => {
    const info = describeAIError(
      'Local model error 404 Not Found: {"error":"model not found"}',
    );
    expect(info.message).toContain("localInference.models.coder");
    expect(info.message).toContain("OLLAMA_HOST");
    expect(info.command).toBe("mdopener-mcp setup --local");
    expect(info.setup).toBe("config");
  });

  it("a local model server error gives its status and the doctor", () => {
    const info = describeAIError("Local model error 500 Internal Server Error: boom");
    expect(info.message).toContain("HTTP 500");
    expect(info.command).toBe("mdopener-mcp doctor");
  });

  it("an unknown Anthropic model gives supported recovery without a nonexistent model setting", () => {
    const info = describeAIError(
      'Anthropic error 404 Not Found: {"type":"error","error":{"type":"not_found_error","message":"model: claude-nope"}}',
    );
    expect(info.message).toContain("model: claude-nope");
    expect(info.message).toContain("ANTHROPIC_BASE_URL");
    expect(info.message).not.toContain("Pick another model in Preferences");
    expect(info.setup).toBe("config");
  });

  it("a prompt over the model's limit says to select less", () => {
    const info = describeAIError(
      'Anthropic error 400 Bad Request: {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 250000 tokens > 200000 maximum"}}',
    );
    expect(info.message).toContain("too long for this model");
    expect(info.setup).toBe("config");
  });

  it("any other Anthropic 4xx quotes Anthropic's reason", () => {
    const info = describeAIError(
      'Anthropic error 400 Bad Request: {"type":"error","error":{"type":"invalid_request_error","message":"max_tokens: must be at least 1"}}',
    );
    expect(info.message).toBe(
      "Anthropic refused the request: max_tokens: must be at least 1. Change what it names, then send again.",
    );
    expect(info.setup).toBe("config");
    const nonJson = describeAIError(
      "Anthropic error 422 Unprocessable Entity: not json",
    );
    expect(nonJson.message).toContain("(HTTP 422)");
    expect(nonJson.message).toContain("Details");
    expect(nonJson.setup).toBe("config");
  });

  // The words the backend and the hosted provider really fail with
  // (src-tauri/src/ai.rs, afm.rs and registry.ts), each with the next step
  // the user is given and whether a retry can help.
  it.each([
    {
      name: "an Anthropic key that was never saved",
      raw: "Anthropic: no API key configured",
      says: "Add one in Preferences, Anthropic API key",
      setup: "key",
    },
    {
      name: "an Anthropic key without permission",
      raw: 'Anthropic error 403 Forbidden: {"type":"error","error":{"type":"permission_error","message":"nope"}}',
      says: "Replace it in Preferences",
      setup: "key",
    },
    {
      name: "an Anthropic account out of credit",
      raw: 'Anthropic error 400 Bad Request: {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}',
      says: "out of credit",
      setup: "credit",
    },
    {
      name: "Anthropic overloaded mid-answer",
      raw: "Anthropic stream error: overloaded_error: Overloaded. Wait a moment, then send the message again.",
      says: "overloaded right now",
      setup: undefined,
    },
    {
      name: "an Anthropic server error",
      raw: "Anthropic error 500 Internal Server Error: {}",
      says: "Anthropic had a server error. Wait a moment, then retry.",
      setup: undefined,
    },
    {
      name: "Anthropic taking too long",
      raw: "Anthropic request failed: operation timed out. Check your network connection and any proxy or VPN, then send the message again.",
      says: "Anthropic took too long to answer",
      setup: undefined,
    },
    {
      name: "an answer cut off mid-stream",
      raw: "Stream read error: error decoding response body. The connection dropped mid-answer; send the message again.",
      says: "Check your internet connection, then retry",
      setup: undefined,
    },
    {
      name: "a hosted token that was never saved",
      raw: "Hosted provider: no bearer token configured",
      says: "Replace it in Preferences, Hosted AI",
      setup: "key",
    },
    {
      name: "a hosted server error",
      raw: "Hosted provider: request failed with status 503",
      says: "Ashlr MD Cloud had a server error. Wait a moment, then retry.",
      setup: undefined,
    },
    {
      name: "a hosted token the account is not allowed to use",
      raw: "Hosted provider: request failed with status 403",
      says: "Check the token in Preferences, Hosted AI",
      setup: "key",
    },
    {
      name: "a hosted request the server refuses",
      raw: "Hosted provider: request failed with status 400",
      says: "Ashlr MD Cloud refused the request (HTTP 400). Update Ashlr MD",
      setup: "config",
    },
    {
      name: "a hosted answer with no body",
      raw: "Hosted provider: empty response body",
      says: "Ashlr MD Cloud sent no answer. Wait a moment, then retry.",
      setup: undefined,
    },
    {
      name: "the on-device model switched off",
      raw: "Apple Foundation Models unavailable: Apple Intelligence is not enabled",
      says: "Turn on Apple Intelligence in System Settings, then restart Ashlr MD",
      setup: undefined,
    },
    {
      name: "a request that timed out with no provider named",
      raw: "request timed out",
      says: "Could not reach the AI service",
      setup: undefined,
    },
  ])("$name: $says", ({ raw, says, setup }) => {
    const info = describeAIError(new Error(raw));
    expect(info.message).toContain(says);
    expect(info.setup).toBe(setup);
    expect(info.detail).toBe(raw);
    expect(info.message).not.toContain("{");
  });

  // The mdopener-afm sidecar's unavailability reasons each name a different
  // fix: an ineligible device can never turn Apple Intelligence on, and a
  // model still downloading just needs time.
  it.each([
    {
      name: "an ineligible device says to pick another provider, not to turn it on",
      raw: "Apple Foundation Models unavailable: This device is not eligible for Apple Intelligence; pick another AI provider in the AI sidebar",
      says: "cannot run the on-device model",
      notSays: "Turn on Apple Intelligence",
    },
    {
      name: "a still-downloading model says to wait, not to retry",
      raw: "Apple Foundation Models unavailable: Apple Intelligence model is not yet downloaded or ready; wait for the download in System Settings to finish, then restart the app",
      says: "still downloading",
      notSays: "Turn on Apple Intelligence",
    },
    {
      name: "switched off still says where to turn it on",
      raw: "Apple Foundation Models unavailable: Apple Intelligence is not enabled: turn it on in System Settings, Apple Intelligence & Siri, then restart the app",
      says: "Turn on Apple Intelligence",
      notSays: "still downloading",
    },
  ])("$name", ({ raw, says, notSays }) => {
    const info = describeAIError(new Error(raw));
    expect(info.message).toContain(says);
    expect(info.message).not.toContain(notSays);
  });

  // A generation failure from the sidecar already carries its cause and
  // the next step in one line, so it is shown as-is.
  it("an on-device generation error shows the sidecar's own cause and fix", () => {
    const raw =
      "Apple Foundation Models: rate limited, too many on-device requests. Wait a moment, then send again";
    const info = describeAIError(raw);
    expect(info.message).toBe(raw);
    expect(info.detail).toBe(raw);
  });

  it("an Anthropic client that cannot be built names the settings, not a retry", () => {
    // ai.rs's anthropic_setup_error: nothing was sent, so waiting fixes
    // nothing. It used to read "The AI request failed. Wait a moment, then
    // retry."
    const raw =
      "Anthropic client setup failed: builder error. Check ANTHROPIC_BASE_URL and any proxy settings, then send the message again.";
    const info = describeAIError(raw);
    expect(info.message).toContain("ANTHROPIC_BASE_URL");
    expect(info.message).toContain("proxy");
    expect(info.message).not.toContain("retry");
    expect(info.setup).toBe("config");
    expect(info.detail).toBe(raw);
  });

  it("quotes Anthropic's reason without doubling its closing period", () => {
    const info = describeAIError(
      'Anthropic error 400 Bad Request: {"type":"error","error":{"type":"invalid_request_error","message":"`temperature` and `top_p` cannot both be specified for this model. Please use only one. "}}',
    );
    expect(info.message).toBe(
      "Anthropic refused the request: `temperature` and `top_p` cannot both be specified for this model. Please use only one. Change what it names, then send again.",
    );
    // A reason that is only punctuation is no reason.
    expect(
      describeAIError('Anthropic error 400 Bad Request: {"error":{"message":" . "}}')
        .message,
    ).toContain("(HTTP 400)");
  });

  it("an Ollama failure that is neither a stopped server nor a missing model still names a check", () => {
    const info = describeAIError(
      'Ollama error 500 Internal Server Error: {"error":"model requires more system memory"}',
    );
    expect(info.message).toBe(
      "Ollama could not answer. Check that it is running, then retry.",
    );
    expect(info.command).toBe("ollama serve");
    expect(info.setup).toBeUndefined();
  });

  it("an Ollama 404 that names no model pulls the default one", () => {
    const info = describeAIError("Ollama error 404 Not Found: no model detected");
    expect(info.message).toBe(
      "Ollama has no model to answer with. Pull one, then retry.",
    );
    expect(info.command).toBe("ollama pull llama3.2");
  });

  it("never throws, whatever is thrown at it", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const thrown of [circular, undefined, null, 42, Symbol("x"), () => {}]) {
      const info = describeAIError(thrown);
      expect(info.message).toBe("The AI request failed. Wait a moment, then retry.");
      expect(typeof info.detail).toBe("string");
    }
  });

  it("aiErrorLine adds the command only when the next step has one", () => {
    expect(aiErrorLine("Local model request failed: connection refused")).toMatch(
      / \(mdopener-mcp doctor\)$/,
    );
    expect(aiErrorLine("Anthropic error 500 Internal Server Error: {}")).toBe(
      "Anthropic had a server error. Wait a moment, then retry.",
    );
  });

  it("messages use no em-dashes", () => {
    for (const raw of [
      ANTHROPIC_401,
      "Ollama request failed: x",
      "Ollama not reachable",
      'Ollama error 404 Not Found: {"error":"model \\"qwen2.5\\" not found"}',
      "Offline mode (localInference.offline in ~/.ashlr/config.json): cloud AI is disabled. No request was sent.",
      "localInference is not configured in ~/.ashlr/config.json",
      "localInference.baseUrl: remote-requires-https",
      "Local model request failed: connection refused",
      'Local model error 404 Not Found: {"error":"model not found"}',
      "Local model error 500 Internal Server Error: boom",
      'Anthropic error 404 Not Found: {"type":"error","error":{"type":"not_found_error","message":"model: claude-nope"}}',
      'Anthropic error 400 Bad Request: {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long"}}',
      "Anthropic error 422 Unprocessable Entity: not json",
      "Anthropic client setup failed: builder error",
      "zzz",
    ]) {
      expect(describeAIError(new Error(raw)).message).not.toContain("—");
    }
  });
});

describe("isAbortError", () => {
  it("accepts an AbortError, an Aborted error and an Aborted string", () => {
    expect(isAbortError(new DOMException("x", "AbortError"))).toBe(true);
    expect(isAbortError(new Error("Aborted"))).toBe(true);
    expect(isAbortError("Aborted")).toBe(true);
  });
  it("rejects other failures", () => {
    expect(isAbortError(new Error("boom"))).toBe(false);
    expect(isAbortError(new DOMException("x", "NetworkError"))).toBe(false);
    expect(isAbortError(undefined)).toBe(false);
  });
});

describe("noProviderSetupHint", () => {
  it("offers the on-device model only on a Mac", () => {
    expect(noProviderSetupHint(true)).toContain("Apple Intelligence");
    expect(noProviderSetupHint(false)).not.toContain("Apple");
    for (const mac of [true, false]) {
      expect(noProviderSetupHint(mac)).toContain("Ollama");
      expect(noProviderSetupHint(mac)).toContain("Anthropic API key in Preferences");
      expect(noProviderAnswer(mac)).toBe(
        `No AI provider is available. ${noProviderSetupHint(mac)}`,
      );
    }
  });
});
