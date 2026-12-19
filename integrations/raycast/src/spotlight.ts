/**
 * The Markdown files the command lists, kept apart from `recent.tsx` (which
 * needs `@raycast/api`) so `bun run test` can run it.
 */

import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import { parsePaths } from "./deeplink";

const execute = promisify(execFile);
const query = ["md", "markdown", "mdown", "mkd", "mdx"]
  .map((ext) => `kMDItemFSName == '*.${ext}'cd`).join(" || ");

/**
 * Spotlight's NUL-separated paths of every indexed Markdown file. The output
 * has no size cap: it was 4 MB, and a disk with more Markdown paths than
 * that (40,000 or so, which a few `node_modules` reach) failed the command.
 */
export async function spotlight(command = "/usr/bin/mdfind", args = ["-0", query]): Promise<string> {
  const { stdout } = await execute(command, args, { timeout: 10000, maxBuffer: Infinity });
  return stdout;
}

/** The 50 most recently modified Markdown files Spotlight knows, newest first. */
export async function recentFiles(search: () => Promise<string> = spotlight): Promise<string[]> {
  const entries = await Promise.all(parsePaths(await search()).map(async (path) => {
    try {
      const info = await stat(path);
      return info.isFile() ? { path, time: info.mtimeMs } : undefined;
    } catch { return undefined; } // Omit files removed since Spotlight indexed them.
  }));
  return entries.filter((entry) => entry !== undefined)
    .sort((a, b) => b.time - a.time).slice(0, 50).map((entry) => entry.path);
}
