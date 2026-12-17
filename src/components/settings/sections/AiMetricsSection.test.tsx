/**
 * The "AI Metrics" section of Preferences is the local-only dashboard: a pie
 * of which provider tier was used, average latencies, success/abort rates,
 * and a Clear button. All data comes from lib/telemetry's localStorage record;
 * these tests seed it in the shape recordSuccess/recordFailure/recordAbort
 * write (telemetry.test.ts covers the recording side).
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  METRICS_STORAGE_KEY,
  type ProviderMetricEntry,
  recordSuccess,
} from "../../../lib/telemetry";
import { AiMetricsSection } from "./AiMetricsSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function clearButton(): HTMLButtonElement {
  const btn = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Clear all AI provider metrics"]',
  );
  expect(btn).not.toBeNull();
  return btn!;
}

/** Persist `providers` as the metrics record the dashboard reads. */
function seed(providers: Record<string, Partial<ProviderMetricEntry>>) {
  const entries = Object.fromEntries(
    Object.entries(providers).map(([providerId, p]) => [
      providerId,
      {
        providerId,
        tier: 0,
        successCount: 0,
        failureCount: 0,
        abortCount: 0,
        totalLatencyMs: 0,
        lastUsedAt: 0,
        ...p,
      },
    ]),
  );
  localStorage.setItem(
    METRICS_STORAGE_KEY,
    JSON.stringify({ version: 1, providers: entries }),
  );
}

/** The legend row and the table row for a provider id. */
function legendRow(provider: string): HTMLElement {
  const row = [...host.querySelectorAll<HTMLElement>(".ai-metrics-legend-row")].find(
    (el) => el.textContent?.includes(provider),
  );
  expect(row, `legend "${provider}"`).toBeDefined();
  return row!;
}

function tableRow(provider: string): HTMLElement {
  const row = [...host.querySelectorAll<HTMLElement>("tbody tr")].find((el) =>
    el.textContent?.includes(provider),
  );
  expect(row, `row "${provider}"`).toBeDefined();
  return row!;
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render() {
  await act(async () => root.render(createElement(AiMetricsSection)));
}

describe("Preferences: AI provider metrics", () => {
  it("says there is nothing to show before any generation, with Clear off", async () => {
    await render();
    expect(host.textContent).toContain("No AI usage recorded yet");
    expect(clearButton().disabled).toBe(true);
    expect(host.querySelector("table")).toBeNull();
  });

  it("summarizes each provider: tier, calls, latency and success rate", async () => {
    seed({
      ollama: {
        tier: 1,
        successCount: 2,
        failureCount: 1,
        totalLatencyMs: 400,
        lastUsedAt: 100,
      },
      anthropic: {
        tier: 2,
        successCount: 1,
        failureCount: 1, // a user abort is recorded inside failureCount
        abortCount: 1,
        totalLatencyMs: 2000,
        lastUsedAt: 200,
      },
    });
    await render();

    // Legend lists the most recently used provider first.
    const legend = [...host.querySelectorAll(".ai-metrics-legend-row")];
    expect(legend[0].textContent).toContain("anthropic");
    expect(legendRow("ollama").textContent).toContain("Tier 1 · Local");
    expect(legendRow("ollama").textContent).toContain("3 calls");
    expect(legendRow("anthropic").textContent).toContain("Tier 2 · Cloud (BYO key)");
    expect(legendRow("anthropic").textContent).toContain("2 calls");

    // The chart is a real pie once two providers share the data.
    expect(
      host.querySelector('svg[aria-label="Usage distribution"] path'),
    ).not.toBeNull();

    // Latency bars carry the per-provider averages, in the same order.
    const bars = [...host.querySelectorAll(".ai-metrics-bar-row")];
    expect(bars[0].getAttribute("title")).toContain("anthropic");
    expect(
      [...host.querySelectorAll(".ai-metrics-bar-value")].map((el) => el.textContent),
    ).toEqual(["2.0 s", "200 ms"]);

    // The table splits real failures from user aborts, with the rate including both.
    const anthropic = tableRow("anthropic");
    expect(anthropic.children[1].textContent).toBe("1"); // success
    expect(anthropic.children[2].textContent).toBe("0"); // failures excl. aborts
    expect(anthropic.children[3].textContent).toBe("1"); // aborts
    expect(anthropic.children[4].textContent).toBe("50%");
    expect(tableRow("ollama").children[4].textContent).toBe("67%");

    expect(host.textContent).toContain("2 providers tracked");
    expect(clearButton().disabled).toBe(false);
  });

  it("draws a full circle for a single provider and a dash for no latency", async () => {
    seed({ hosted: { tier: 3, failureCount: 1, lastUsedAt: 5 } });
    await render();
    const svg = host.querySelector('svg[aria-label="Usage distribution"]');
    expect(svg?.querySelector("circle")).not.toBeNull();
    expect(svg?.querySelector("path")).toBeNull();
    // A provider with no successful generation has no average to show.
    expect(host.querySelector(".ai-metrics-bar-value")?.textContent).toBe("-");
    const row = tableRow("hosted");
    expect(row.children[4].textContent).toBe("0%");
    expect(host.textContent).toContain("1 provider tracked");
  });

  it("Clear metrics wipes the dashboard and the stored record", async () => {
    recordSuccess("ollama", 1, 100);
    await render();
    expect(host.querySelector("table")).not.toBeNull();

    await act(async () => clearButton().click());
    expect(host.textContent).toContain("No AI usage recorded yet");
    expect(host.querySelector("table")).toBeNull();
    expect(clearButton().disabled).toBe(true);
    expect(localStorage.getItem(METRICS_STORAGE_KEY)).toBeNull();
  });
});
