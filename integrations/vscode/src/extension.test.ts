/**
 * What the two commands do, run against a stand-in for the `vscode` module
 * (the real one exists only inside VS Code). The stand-in launches a link the
 * way VS Code does, so the tests see the URL the operating system is handed.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, it } from "node:test";
import Module = require("node:module");

// ─── The `vscode` stand-in ───────────────────────────────────────────────────

interface FakeDocument {
  uri: { fsPath: string; scheme: string };
  isUntitled: boolean;
}

const host = {
  editor: undefined as { document: FakeDocument } | undefined,
  settings: {} as Record<string, unknown>,
  /** What `openExternal` answers: the link opened, did not, or threw. */
  linkOpens: true as boolean | "throws",
  launched: [] as string[],
  info: [] as string[],
  errors: [] as string[],
  commands: new Map<string, (...args: unknown[]) => unknown>(),
};

/** `Uri.parse` keeps the decoded form, as VS Code's `URI` does. */
function parseUri(value: string) {
  return { toString: (_skipEncoding?: boolean) => decodeURIComponent(value) };
}

const fakeVscode = {
  window: {
    get activeTextEditor() {
      return host.editor;
    },
    showInformationMessage: (message: string) => void host.info.push(message),
    showErrorMessage: (message: string) => void host.errors.push(message),
  },
  workspace: {
    getConfiguration: (section: string) => ({
      get: (key: string) => host.settings[`${section}.${key}`],
    }),
  },
  env: {
    // VS Code opens a string as it is, and a Uri as
    // `encodeURI(uri.toString(true))` (`_resolveExternalUriOpenTarget` in its
    // openerService.ts), which leaves a decoded `&` or `#` bare.
    openExternal: async (target: string | ReturnType<typeof parseUri>) => {
      if (host.linkOpens === "throws") throw new Error("no handler");
      if (!host.linkOpens) return false;
      host.launched.push(
        typeof target === "string" ? target : encodeURI(target.toString(true)),
      );
      return true;
    },
  },
  Uri: { parse: parseUri },
  commands: {
    registerCommand: (id: string, run: (...args: unknown[]) => unknown) => {
      host.commands.set(id, run);
      return { dispose: () => host.commands.delete(id) };
    },
  },
};

type Loader = (request: string, ...rest: unknown[]) => unknown;
const internals = Module as unknown as { _load: Loader };
const realLoad = internals._load;
internals._load = (request, ...rest) =>
  request === "vscode" ? fakeVscode : realLoad(request, ...rest);

// Loaded after the hook above, which a hoisted `import` would run before.
const { activate } = require("./extension") as typeof import("./extension");

// ─── Helpers ─────────────────────────────────────────────────────────────────

const OPEN = "ashlr-md.openInAshlr";
const OPEN_EDIT = "ashlr-md.openInAshlrEditMode";

function edit(fsPath: string, extra: Partial<FakeDocument> = {}): void {
  host.editor = {
    document: { uri: { fsPath, scheme: "file" }, isUntitled: false, ...extra },
  };
}

async function run(id: string, ...args: unknown[]): Promise<void> {
  const command = host.commands.get(id);
  assert.ok(command, `${id} is registered`);
  await command(...args);
}

/** The one link launched, parsed the way the app reads it. */
function launchedLink(): URL {
  assert.equal(host.launched.length, 1, "one link is launched");
  return new URL(host.launched[0]);
}

/**
 * A Markdown file that is also a script: the fallback runs
 * `<cliPath> -- <file>`, so with Node as the CLI the file stands in for
 * `mdopen` and records that it ran.
 */
function scriptedNote(body: string): { path: string; ran: string } {
  const dir = mkdtempSync(join(tmpdir(), "ashlr-md-vscode-"));
  const ran = join(dir, "ran.txt");
  const path = join(dir, "note.md");
  writeFileSync(
    path,
    `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "ran");${body}`,
  );
  return { path, ran };
}

beforeEach(() => {
  host.editor = undefined;
  host.settings = {};
  host.linkOpens = true;
  host.launched = [];
  host.info = [];
  host.errors = [];
  host.commands.clear();
  activate({ subscriptions: [] } as never);
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("activate", () => {
  it("registers every command the manifest contributes, and no other", () => {
    const manifest = JSON.parse(
      readFileSync(join(__dirname, "..", "package.json"), "utf8"),
    ) as { contributes: { commands: { command: string }[] } };
    assert.deepEqual(
      [...host.commands.keys()].sort(),
      manifest.contributes.commands.map((c) => c.command).sort(),
    );
  });

  it("hands its commands to VS Code to dispose", () => {
    const subscriptions: { dispose(): void }[] = [];
    host.commands.clear();
    activate({ subscriptions } as never);
    assert.equal(subscriptions.length, 2);
    for (const s of subscriptions) s.dispose();
    assert.equal(host.commands.size, 0);
  });
});

describe("Open in Ashlr MD", () => {
  it("launches the deep link for the file on disk", async () => {
    edit("/Users/me/notes/plan.md");
    await run(OPEN);
    const link = launchedLink();
    assert.equal(link.protocol, "mdopener:");
    assert.equal(link.hostname, "open");
    assert.equal(link.searchParams.get("path"), "/Users/me/notes/plan.md");
    assert.equal(link.searchParams.get("mode"), null);
    assert.deepEqual([host.info, host.errors], [[], []]);
  });

  // VS Code rewrote the link before launching it, so `Q&A.md` arrived as
  // `path=/Users/me/Q` and `C# notes.md` lost everything after the `#`.
  it("keeps a path with URL metacharacters whole", async () => {
    for (const path of [
      "/Users/me/Q&A.md",
      "/Users/me/C# notes.md",
      "/Users/me/R&D/50% done + more?.md",
      "/文書/café ☕.markdown",
      "C:\\Users\\me\\My Notes\\a&b.md",
    ]) {
      host.launched = [];
      edit(path);
      await run(OPEN);
      const link = launchedLink();
      assert.equal(link.searchParams.get("path"), path);
      assert.equal([...link.searchParams].length, 1, path);
      assert.equal(link.hash, "", path);
    }
  });

  it("opens in edit mode when the setting is on", async () => {
    host.settings["ashlr-md.openInEditMode"] = true;
    edit("/notes/a.md");
    await run(OPEN);
    assert.equal(launchedLink().searchParams.get("mode"), "edit");
  });

  it("ignores the resource a menu passes as its first argument", async () => {
    edit("/notes/a.md");
    await run(OPEN, { fsPath: "/notes/other.md", scheme: "file" });
    const link = launchedLink();
    assert.equal(link.searchParams.get("path"), "/notes/a.md");
    assert.equal(link.searchParams.get("mode"), null);
  });

  it("says to open a file when there is no editor", async () => {
    await run(OPEN);
    assert.deepEqual(host.launched, []);
    assert.equal(host.info.length, 1);
    assert.match(host.info[0], /no active editor/);
  });

  it("says to save an untitled document first", async () => {
    edit("Untitled-1", {
      uri: { fsPath: "Untitled-1", scheme: "untitled" },
      isUntitled: true,
    });
    await run(OPEN);
    assert.deepEqual(host.launched, []);
    assert.equal(host.info.length, 1);
    assert.match(host.info[0], /save the file to disk first/);
  });

  it("says which files it opens for one it does not", async () => {
    for (const path of ["/notes/a.txt", "/notes/.hidden.md"]) {
      host.info = [];
      edit(path);
      await run(OPEN);
      assert.deepEqual(host.launched, []);
      assert.equal(host.info.length, 1);
      assert.match(host.info[0], /opens only Markdown files/);
    }
  });
});

describe("Open in Ashlr MD (Edit Mode)", () => {
  it("opens in edit mode whatever the setting says", async () => {
    host.settings["ashlr-md.openInEditMode"] = false;
    edit("/notes/a b.md");
    await run(OPEN_EDIT);
    const link = launchedLink();
    assert.equal(link.searchParams.get("path"), "/notes/a b.md");
    assert.equal(link.searchParams.get("mode"), "edit");
  });

  it("refuses the same files the plain command refuses", async () => {
    edit("/notes/a.txt");
    await run(OPEN_EDIT);
    assert.deepEqual(host.launched, []);
    assert.equal(host.info.length, 1);
  });
});

describe("the mdopen fallback", () => {
  it("is not run when the link opened", async () => {
    const note = scriptedNote("");
    host.settings["ashlr-md.cliPath"] = process.execPath;
    edit(note.path);
    await run(OPEN);
    assert.equal(host.launched.length, 1);
    assert.equal(existsSync(note.ran), false);
  });

  for (const linkOpens of [false, "throws"] as const) {
    it(`opens the file when the link ${linkOpens ? "throws" : "does not open"}`, async () => {
      const note = scriptedNote("");
      host.linkOpens = linkOpens;
      // Surrounding spaces in the setting are not part of the path.
      host.settings["ashlr-md.cliPath"] = `  ${process.execPath} `;
      edit(note.path);
      await run(OPEN);
      assert.equal(readFileSync(note.ran, "utf8"), "ran");
      assert.deepEqual([host.info, host.errors], [[], []]);
    });
  }

  it("passes on why mdopen could not open the file", async () => {
    const note = scriptedNote(
      'process.stderr.write("mdopen: note.md: No such file\\n"); process.exit(1)',
    );
    host.linkOpens = false;
    host.settings["ashlr-md.cliPath"] = process.execPath;
    edit(note.path);
    await run(OPEN);
    assert.deepEqual(host.errors, [
      "Ashlr MD: could not open the file (mdopen: note.md: No such file).",
    ]);
  });

  it("says how to install when mdopen cannot be run", async () => {
    const missing = join(tmpdir(), "no-such-mdopen-for-ashlr-md-tests");
    host.linkOpens = false;
    host.settings["ashlr-md.cliPath"] = missing;
    edit("/notes/a.md");
    await run(OPEN);
    assert.equal(host.errors.length, 1);
    assert.ok(host.errors[0].includes(`\`${missing}\` could not be run`));
    assert.match(host.errors[0], /https:\/\/md\.ashlr\.ai/);
    assert.match(host.errors[0], /ashlr-md\.cliPath/);
  });

  it("looks for `mdopen` on PATH when the setting is blank", async () => {
    const path = process.env.PATH;
    // An empty PATH, so an installed mdopen is not launched by the test.
    process.env.PATH = mkdtempSync(join(tmpdir(), "ashlr-md-vscode-path-"));
    try {
      host.linkOpens = false;
      host.settings["ashlr-md.cliPath"] = "   ";
      edit("/notes/a.md");
      await run(OPEN);
    } finally {
      process.env.PATH = path;
    }
    assert.equal(host.errors.length, 1);
    assert.ok(host.errors[0].includes("`mdopen` could not be run"));
  });
});
