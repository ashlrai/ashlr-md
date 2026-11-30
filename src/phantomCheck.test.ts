// scripts/phantom-check.sh is metadata only: it may run `phantom --version`
// and nothing else. These tests put a fake `phantom` on PATH that records
// its arguments, so any other call (for example reveal) would be caught.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const script = resolve(__dirname, "../scripts/phantom-check.sh");

function gitBash(): { command: string; tools: string } | null {
  const candidates: string[] = [];
  for (const dir of (process.env.PATH ?? "").split(";")) {
    if (dir) candidates.push(join(dir, "bash.exe"));
  }
  for (const root of [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    "C:\\Program Files",
  ]) {
    if (!root) continue;
    candidates.push(join(root, "Git", "bin", "bash.exe"));
    candidates.push(join(root, "Git", "usr", "bin", "bash.exe"));
  }
  const command = candidates.find((path) => existsSync(path));
  if (!command) return null;
  const dir = dirname(command);
  const tools = existsSync(join(dir, "head.exe"))
    ? dir
    : join(dirname(dir), "usr", "bin");
  if (!existsSync(join(tools, "head.exe"))) return null;
  return { command, tools };
}

function windowsEnv(pathDir: string, tools: string): NodeJS.ProcessEnv {
  const systemRoot = process.env.SYSTEMROOT ?? process.env.SystemRoot;
  const env: NodeJS.ProcessEnv = {
    PATH: [pathDir, tools].filter(Boolean).join(delimiter),
    HOME: pathDir,
  };
  if (systemRoot) {
    env.SYSTEMROOT = systemRoot;
    env.SystemRoot = process.env.SystemRoot ?? systemRoot;
    env.COMSPEC = process.env.COMSPEC ?? join(systemRoot, "System32", "cmd.exe");
  }
  if (process.env.WINDIR) env.WINDIR = process.env.WINDIR;
  return env;
}

function run(pathDir: string) {
  if (process.platform !== "win32") {
    return spawnSync("/bin/bash", [script], {
      env: { PATH: `${pathDir}:/usr/bin:/bin`, HOME: pathDir },
      encoding: "utf8",
    });
  }
  const bash = gitBash();
  if (!bash) throw new Error("Git bash is required to run phantom-check.sh");
  return spawnSync(bash.command, [script], {
    env: windowsEnv(pathDir, bash.tools),
    encoding: "utf8",
  });
}

function fakePhantom(body: string) {
  const dir = mkdtempSync(join(tmpdir(), "phmcheck-"));
  const bin = join(dir, "phantom");
  writeFileSync(bin, body);
  chmodSync(bin, 0o755);
  if (process.platform === "win32") {
    // Node's chmod does not set the MSYS exec bit; Git bash's chmod does.
    const bash = gitBash();
    if (!bash) throw new Error("Git bash is required to run phantom-check.sh");
    const marked = spawnSync(bash.command, ["-c", 'chmod +x "$1"', "chmod", bin], {
      env: windowsEnv(dir, bash.tools),
      encoding: "utf8",
    });
    if (marked.status !== 0) {
      const detail = marked.stderr || marked.error?.message || "chmod +x failed";
      throw new Error(detail);
    }
  }
  return dir;
}

describe("phantom-check.sh", () => {
  it("reports the version and only passes --version", () => {
    const dir = fakePhantom(
      `#!/bin/sh\necho "$@" >> "$0.args"\necho "phantom 9.9.9"\n`,
    );
    const r = run(dir);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("installed (phantom 9.9.9)");
    expect(r.stdout).toContain("phantom exec --");
    expect(readFileSync(join(dir, "phantom.args"), "utf8").trim()).toBe("--version");
  });

  it("says not installed when phantom is absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "phmcheck-empty-"));
    const r = run(dir);
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("Phantom: not installed (optional)");
  });

  it("does not fail when --version errors", () => {
    const dir = fakePhantom("#!/bin/sh\nexit 3\n");
    const r = run(dir);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("version unavailable");
  });
});
