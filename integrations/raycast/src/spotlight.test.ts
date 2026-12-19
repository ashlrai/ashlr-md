import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recentFiles, spotlight } from "./spotlight";

/** A directory of files, each last modified `age` seconds ago. */
function folder(files: Record<string, number>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-md-raycast-")));
  for (const [name, age] of Object.entries(files)) {
    writeFileSync(join(dir, name), "# note\n");
    const time = Date.now() / 1000 - age;
    utimesSync(join(dir, name), time, time);
  }
  return dir;
}

/** What Spotlight prints for these paths. */
const found = (paths: string[]) => async () => paths.map((path) => `${path}\0`).join("");

test("lists the most recently modified file first", async () => {
  const dir = folder({ "old.md": 3000, "new note.md": 10, "middle.markdown": 500 });
  const paths = ["old.md", "new note.md", "middle.markdown"].map((name) => join(dir, name));
  assert.deepEqual(await recentFiles(found(paths)),
    [join(dir, "new note.md"), join(dir, "middle.markdown"), join(dir, "old.md")]);
});

test("lists 50 files at most, the newest ones", async () => {
  const names = Array.from({ length: 60 }, (_, i) => `n${i}.md`);
  const dir = folder(Object.fromEntries(names.map((name, i) => [name, i * 60])));
  const listed = await recentFiles(found(names.map((name) => join(dir, name)).reverse()));
  assert.deepEqual(listed, names.slice(0, 50).map((name) => join(dir, name)));
});

test("omits a file removed since it was indexed, a folder and a file the app does not open", async () => {
  const dir = folder({ "kept.md": 10, "gone.md": 20, ".hidden.md": 30, "notes.txt": 40 });
  rmSync(join(dir, "gone.md"));
  mkdirSync(join(dir, "folder.md"));
  const paths = ["gone.md", "folder.md", ".hidden.md", "notes.txt", "kept.md", "kept.md"]
    .map((name) => join(dir, name));
  assert.deepEqual(await recentFiles(found(paths)), [join(dir, "kept.md")]);
});

test("lists nothing when Spotlight finds nothing", async () => {
  assert.deepEqual(await recentFiles(found([])), []);
});

// 8.5 MB came back on a developer's disk; over the old 4 MB cap the command
// showed "Could not read Spotlight results" in place of the list.
test("reads Spotlight output larger than 4 MB", async () => {
  const print = 'const line = "/tmp/" + "n".repeat(95) + ".md\\0"; process.stdout.write(line.repeat(60000));';
  const output = await spotlight(process.execPath, ["-e", print]);
  assert.equal(output.length, 60000 * 104);
  assert.ok(output.length > 4 * 1024 * 1024);
});

test("fails, so the command can say so, when Spotlight cannot be run or exits with an error", async () => {
  await assert.rejects(spotlight(join(tmpdir(), "no-such-mdfind-for-ashlr-md-tests")));
  await assert.rejects(spotlight(process.execPath, ["-e", "process.exit(2)"]));
  await assert.rejects(recentFiles(() => spotlight(process.execPath, ["-e", "process.exit(2)"])));
});
