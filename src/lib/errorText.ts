/**
 * errorText.ts — a thrown failure as the text a toast or status line shows.
 *
 * The backend reports a failed file operation with the operating system's
 * own words: `Could not read /n/a.md: No such file or directory (os error
 * 2)`. That says what failed, but not why in plain words, nor what to do.
 * Here the common ones (gone, no permission, blocked by macOS, disk full,
 * read-only, a folder, locked by another app) get a plain reason and the
 * next step. Anything else is shown as thrown.
 *
 * Only what is shown goes through here: callers that test the raw error
 * (`isMissingFileError`) or hand it to an agent keep the original.
 */

import { hostPlatform, type Platform } from "./platform";

interface Plain {
  /** Why, in place of the OS's words. */
  reason: string;
  /** What to do next, as a sentence. */
  fix: string;
}

const GONE: Plain = {
  reason: "it is not there (moved, renamed or deleted)",
  fix: "Check where it is now, then try again.",
};
const NO_PERMISSION: Plain = {
  reason: "you do not have permission",
  fix: "Give yourself access (in a terminal: `chmod u+rw` and the file's path), then try again.",
};
const NO_PERMISSION_WINDOWS: Plain = {
  reason: "access was denied",
  fix: "Clear Read-only or grant yourself access in the file's Properties, then try again.",
};
const BLOCKED_BY_MACOS: Plain = {
  reason: "macOS has not allowed Ashlr MD into that folder",
  fix: "Allow it in System Settings > Privacy & Security > Files and Folders, then try again.",
};
const DISK_FULL: Plain = {
  reason: "the disk is full",
  fix: "Free some space, then try again.",
};
const READ_ONLY: Plain = {
  reason: "the disk or folder is read-only",
  fix: "Save to another folder instead.",
};
const IS_FOLDER: Plain = {
  reason: "it is a folder, not a file",
  fix: "Choose a file inside it.",
};
const LOCKED: Plain = {
  reason: "another app has it open and locked",
  fix: "Close it there, then try again.",
};

const NOT_A_FOLDER: Plain = {
  reason: "part of the path is a file, not a folder",
  fix: "Check the path for a typo or a file where a folder should be, then try again.",
};
const TOO_MANY_OPEN: Plain = {
  reason: "too many files are open at once",
  fix: "Quit other apps or close some documents, then try again.",
};
const NAME_TOO_LONG: Plain = {
  reason: "the file name or path is too long",
  fix: "Shorten the name or move the file closer to the top of the drive, then try again.",
};
const IO_ERROR: Plain = {
  reason:
    "the disk could not be read or written (a drive that was unplugged or is failing)",
  fix: "Reconnect the drive, or copy the file to your Desktop, then try again.",
};
const OUT_OF_QUOTA: Plain = {
  reason: "your disk quota is used up",
  fix: "Delete something you no longer need, or save to another drive.",
};
const SYMLINK_LOOP: Plain = {
  reason: "a shortcut (symlink) in the path points back at itself",
  fix: "Fix or remove the link (in a terminal: `ls -l` and the folder's path shows where it goes), then try again.",
};
const NETWORK_GONE: Plain = {
  reason: "the network drive or shared folder did not answer",
  fix: "Reconnect to it, or copy the file to your Desktop, then try again.",
};
const BAD_NAME: Plain = {
  reason: "the file name has a character Windows does not allow",
  fix: 'Rename it without \\ / : * ? " < > |, then try again.',
};

/**
 * The plain reason for OS error `code`. The numbers mean different things
 * on Windows (5 is "access denied" there, an I/O error elsewhere), so the
 * table is per platform. Only 2 is the same everywhere.
 */
function plainOsError(code: number, on: Platform): Plain | null {
  if (code === 2) return GONE;
  if (on === "windows") {
    if (code === 3) return GONE;
    if (code === 5) return NO_PERMISSION_WINDOWS;
    if (code === 4) return TOO_MANY_OPEN;
    if (code === 19) return READ_ONLY;
    if (code === 123) return BAD_NAME;
    if (code === 206) return NAME_TOO_LONG;
    if (code === 32 || code === 33) return LOCKED;
    if (code === 39 || code === 112) return DISK_FULL;
    if (code === 53 || code === 64 || code === 67) return NETWORK_GONE;
    return null;
  }
  // macOS answers EPERM for a folder its privacy settings keep the app out of.
  if (code === 1) return on === "mac" ? BLOCKED_BY_MACOS : NO_PERMISSION;
  if (code === 13) return NO_PERMISSION;
  if (code === 5) return IO_ERROR;
  if (code === 16) return LOCKED;
  if (code === 20) return NOT_A_FOLDER;
  if (code === 21) return IS_FOLDER;
  if (code === 24 || code === 23) return TOO_MANY_OPEN;
  if (code === (on === "mac" ? 63 : 36)) return NAME_TOO_LONG;
  if (code === (on === "mac" ? 69 : 122)) return OUT_OF_QUOTA;
  if (code === (on === "mac" ? 62 : 40)) return SYMLINK_LOOP;
  if (code === (on === "mac" ? 60 : 110) || code === (on === "mac" ? 70 : 116)) {
    return NETWORK_GONE;
  }
  if (code === 28) return DISK_FULL;
  if (code === 30) return READ_ONLY;
  return null;
}

/** `e` as text: a string as it is, an Error's message, else `String(e)`. */
function rawText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error && e.message) return e.message;
  return String(e);
}

/**
 * `e` as text to show. An OS reason it carries (`<the OS's words> (os error
 * N)`) is replaced by a plain one, and the next step is added at the end.
 */
export function errorText(e: unknown): string {
  const raw = rawText(e);
  const os = /\s*\(os error (\d+)\)/.exec(raw);
  if (!os) return raw;
  const plain = plainOsError(Number(os[1]), hostPlatform());
  if (!plain) return raw;
  // The OS's words run back to the ": " or "(" that introduces them.
  const before = raw.slice(0, os.index);
  const colon = before.lastIndexOf(": ");
  const start = Math.max(colon < 0 ? 0 : colon + 2, before.lastIndexOf("(") + 1);
  const head = raw.slice(0, start);
  const said = `${head}${plain.reason}${raw.slice(os.index + os[0].length)}`;
  return `${said.replace(/[.\s]+$/, "")}. ${plain.fix}`;
}

/**
 * Why `path` could not be read, to follow "Could not open <name>: ". The
 * backend's own lead-in is dropped: a toast used to say both, "Could not
 * open a.md: Could not read /n/a.md: …".
 */
export function readErrorReason(path: string, error: string): string {
  const text = errorText(error);
  const lead = `Could not read ${path}: `;
  return text.startsWith(lead) ? text.slice(lead.length) : text;
}

/**
 * `errorText(e)` that always ends on a next step: an OS failure already
 * carries its own fix, any other reason (a library's exception text) gets
 * `step` after it, so a toast never stops at "Export failed: boom".
 */
export function failureText(e: unknown, step: string): string {
  const text = errorText(e);
  if (text !== rawText(e)) return text;
  return `${text.replace(/[.\s]+$/, "")}. ${step}`;
}

/** `errorText(e)` without its closing period, to end a longer sentence on. */
function noStop(e: unknown): string {
  return errorText(e).replace(/[.\s]+$/, "");
}

/**
 * A Tauri `listen()` that failed to register: what cannot be heard, why, and
 * that restarting retries it — the listener stays dead until then. Used by
 * App.tsx's startup listeners (file opens, drops, changes, renames).
 */
export function listenError(what: string, e: unknown): string {
  return `Could not listen for ${what}: ${noStop(e)}. Restart Ashlr MD to try again.`;
}

/**
 * The launch restore + open-file listener failing together (App.tsx's
 * startup effect): nothing was restored, and a file opened from Finder lands
 * nowhere, so the next step is opening them again.
 */
export function launchOpenError(e: unknown): string {
  return `Could not restore your files or listen for file opens: ${noStop(e)}. Open them again with File > Open.`;
}

/**
 * A command a keyboard shortcut ran that threw (globalKeys): the command is
 * named so the failure is not a bare "a shortcut failed".
 */
export function commandError(title: string, e: unknown): string {
  return `Could not run "${title}": ${failureText(e, "Try it again, or restart Ashlr MD if it keeps failing.")}`;
}

/**
 * Why a clipboard write failed and what to do instead. The common failure is
 * a NotAllowedError when the window is not focused; anything else is met
 * with "copy the text yourself" (the text is always selectable).
 */
export function clipboardError(e: unknown): string {
  const reason = errorText(e);
  if (/not allowed|denied|permission/i.test(reason)) {
    return `Couldn't copy to the clipboard: ${reason}. Click the window to focus it, then copy again.`;
  }
  return `Couldn't copy to the clipboard: ${reason}. Select the text and copy it yourself.`;
}
