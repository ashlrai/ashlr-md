/**
 * errorText.ts — a thrown failure as the text a toast or status line shows.
 *
 * The backend reports a failed file operation with the operating system's
 * own words: `Could not read /n/a.md: No such file or directory (os error
 * 2)`. That says what failed, but not why in plain words, nor what to do.
 * Here the common ones (gone, no permission, blocked by macOS, disk full,
 * read-only, a folder, locked by another app, a name too long, a drive or
 * network share that went away) get a plain reason and the next step.
 * Anything else is shown as thrown.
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
  reason: "part of its path is a file, not a folder",
  fix: "Check the path, then try again.",
};
const NAME_TOO_LONG: Plain = {
  reason: "its name or path is too long",
  fix: "Use a shorter name or a folder nearer the top of the disk.",
};
const BAD_NAME: Plain = {
  reason: 'its name has characters Windows does not allow (\\ / : * ? " < > |)',
  fix: "Rename it without them, then try again.",
};
const QUOTA: Plain = {
  reason: "your disk quota is used up",
  fix: "Delete files you no longer need, or save to another disk.",
};
const DRIVE_GONE: Plain = {
  reason: "the drive or network share is not available",
  fix: "Reconnect the drive or network share, then try again.",
};
const IO_FAILED: Plain = {
  reason: "the disk could not be read or written",
  fix: "Check that the drive is still connected, then try again.",
};
const TOO_MANY_OPEN: Plain = {
  reason: "too many files are open",
  fix: "Close some tabs or restart Ashlr MD, then try again.",
};
const LINK_LOOP: Plain = {
  reason: "its path has a symbolic link that points back to itself",
  fix: "Fix or remove the link, then try again.",
};

/** Windows system error codes (winerror.h). */
const WINDOWS: Record<number, Plain> = {
  2: GONE, // ERROR_FILE_NOT_FOUND
  3: GONE, // ERROR_PATH_NOT_FOUND
  5: NO_PERMISSION_WINDOWS, // ERROR_ACCESS_DENIED
  19: READ_ONLY, // ERROR_WRITE_PROTECT
  21: DRIVE_GONE, // ERROR_NOT_READY: a removable drive was ejected
  32: LOCKED, // ERROR_SHARING_VIOLATION
  33: LOCKED, // ERROR_LOCK_VIOLATION
  39: DISK_FULL, // ERROR_HANDLE_DISK_FULL
  53: DRIVE_GONE, // ERROR_BAD_NETPATH
  64: DRIVE_GONE, // ERROR_NETNAME_DELETED
  67: DRIVE_GONE, // ERROR_BAD_NET_NAME
  112: DISK_FULL, // ERROR_DISK_FULL
  123: BAD_NAME, // ERROR_INVALID_NAME
  206: NAME_TOO_LONG, // ERROR_FILENAME_EXCED_RANGE
  1224: LOCKED, // ERROR_USER_MAPPED_FILE
};

/** errno values macOS and Linux share (below 35 they agree). */
const UNIX: Record<number, Plain> = {
  1: NO_PERMISSION, // EPERM (macOS: see BLOCKED_BY_MACOS)
  2: GONE, // ENOENT
  5: IO_FAILED, // EIO
  13: NO_PERMISSION, // EACCES
  20: NOT_A_FOLDER, // ENOTDIR
  21: IS_FOLDER, // EISDIR
  24: TOO_MANY_OPEN, // EMFILE
  28: DISK_FULL, // ENOSPC
  30: READ_ONLY, // EROFS
};

/** errno values above 34, which macOS (BSD) and Linux number differently. */
const MAC: Record<number, Plain> = {
  62: LINK_LOOP, // ELOOP
  63: NAME_TOO_LONG, // ENAMETOOLONG
  69: QUOTA, // EDQUOT
  70: DRIVE_GONE, // ESTALE: a network share that went away
};
const LINUX: Record<number, Plain> = {
  36: NAME_TOO_LONG, // ENAMETOOLONG
  40: LINK_LOOP, // ELOOP
  116: DRIVE_GONE, // ESTALE
  122: QUOTA, // EDQUOT
};

/**
 * The plain reason for OS error `code`. The numbers mean different things
 * on Windows (5 is "access denied" there, an I/O error elsewhere) and past
 * 34 differ between macOS and Linux too, so the table is per platform.
 */
function plainOsError(code: number, on: Platform): Plain | null {
  if (on === "windows") return WINDOWS[code] ?? null;
  // macOS answers EPERM for a folder its privacy settings keep the app out of.
  if (code === 1 && on === "mac") return BLOCKED_BY_MACOS;
  return UNIX[code] ?? (on === "mac" ? MAC : LINUX)[code] ?? null;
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
  return `Could not run "${title}": ${errorText(e)}`;
}
