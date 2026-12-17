import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "happy-dom",
    globals: true,
    // Worker threads avoid per-file process fork overhead across the 250+ unit
    // files while keeping full per-file isolation. Cap at 4 workers so 4-vCPU
    // CI runners stay saturated without starving real timers on large hosts.
    pool: "threads",
    maxWorkers: 4,
    minWorkers: 1,
    // Milkdown/Crepe mounts take seconds when a shared CI or fleet host is
    // starved of CPU, so the 5 s default expired on healthy code. A passing
    // test never waits for this; only a real hang does.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    include: ["src/**/*.test.{ts,tsx}", "test/**/*.test.ts"],
    setupFiles: ["./src/test-setup.ts"],
    server: {
      deps: {
        // Transform this ESM script so its fs imports honor test fixtures.
        inline: [/\/scripts\/tool-path\.mjs$/],
      },
    },
  },
});
