import { configDefaults, defineWorkspace } from "vitest/config";
import config from "./vitest.config";

const cliTests = [
  "src/cliHelp.test.ts",
  "src/cliVersion.test.ts",
  "test/cli-no-args.test.ts",
  "test/cli-unknown-flag.test.ts",
];

// Vitest 2 walks every test import with the query stripped. A `?raw` import of
// YAML, Markdown, Rust, TOML, HTML, or CSS is then parsed as JavaScript, and
// `vitest --changed` dies before any assertion. Those files are assets.
const rawAssets = [
  "**/*.yml",
  "**/*.yaml",
  "**/*.md",
  "**/*.rs",
  "**/*.toml",
  "**/*.html",
  "**/*.css",
];

export default defineWorkspace([
  {
    assetsInclude: rawAssets,
    test: {
      ...config.test,
      name: "unit",
      exclude: [...configDefaults.exclude, ...cliTests],
    },
  },
  {
    test: {
      name: "cli",
      environment: "node",
      include: cliTests,
      globalSetup: ["./scripts/ci/build-test-cli.ts"],
    },
  },
]);
