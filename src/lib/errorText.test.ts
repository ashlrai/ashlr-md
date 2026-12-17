/**
 * The text shown for a failed file operation. The backend's reason used to
 * be shown as the OS wrote it (`No such file or directory (os error 2)`);
 * the common ones now say why in plain words and what to do next.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commandError,
  errorText,
  launchOpenError,
  listenError,
  readErrorReason,
} from "./errorText";

function on(platform: string): void {
  vi.stubGlobal("navigator", { platform, userAgent: "" });
}

afterEach(() => vi.unstubAllGlobals());

describe("errorText", () => {
  it("says a missing file is gone, on every platform", () => {
    const want =
      "Could not read /n/a.md: it is not there (moved, renamed or deleted). Check where it is now, then try again.";
    for (const p of ["MacIntel", "Linux x86_64"]) {
      on(p);
      expect(
        errorText("Could not read /n/a.md: No such file or directory (os error 2)"),
      ).toBe(want);
    }
    on("Win32");
    expect(
      errorText(
        "Could not read C:\\n\\a.md: The system cannot find the file specified. (os error 2)",
      ),
    ).toBe(
      "Could not read C:\\n\\a.md: it is not there (moved, renamed or deleted). Check where it is now, then try again.",
    );
    expect(
      errorText(
        "Could not read C:\\n\\a.md: The system cannot find the path specified. (os error 3)",
      ),
    ).toContain("it is not there");
  });

  it("names the command that grants access when permission is denied", () => {
    on("Linux x86_64");
    expect(errorText("Could not save /n/a.md: Permission denied (os error 13)")).toBe(
      "Could not save /n/a.md: you do not have permission. Give yourself access (in a terminal: `chmod u+rw` and the file's path), then try again.",
    );
  });

  it("points at the macOS privacy setting for a folder macOS blocks", () => {
    on("MacIntel");
    expect(
      errorText(
        "Could not read /Users/a/Documents/a.md: Operation not permitted (os error 1)",
      ),
    ).toBe(
      "Could not read /Users/a/Documents/a.md: macOS has not allowed Ashlr MD into that folder. Allow it in System Settings > Privacy & Security > Files and Folders, then try again.",
    );
    on("Linux x86_64");
    expect(
      errorText("Could not read /a.md: Operation not permitted (os error 1)"),
    ).toContain("you do not have permission");
  });

  it("reads the code as Windows does on Windows", () => {
    on("Win32");
    expect(errorText("Could not save C:\\a.md: Access is denied. (os error 5)")).toBe(
      "Could not save C:\\a.md: access was denied. Clear Read-only or grant yourself access in the file's Properties, then try again.",
    );
    expect(
      errorText(
        "Could not save C:\\a.md: The process cannot access the file because it is being used by another process. (os error 32)",
      ),
    ).toBe(
      "Could not save C:\\a.md: another app has it open and locked. Close it there, then try again.",
    );
    expect(
      errorText(
        "Could not save C:\\a.md: There is not enough space on the disk. (os error 112)",
      ),
    ).toContain("the disk is full. Free some space, then try again.");
    // 13 and 28 are other errors on Windows: shown as thrown.
    const raw = "Could not save C:\\a.md: The data is invalid. (os error 13)";
    expect(errorText(raw)).toBe(raw);
  });

  it("says a full disk, a read-only disk and a folder in plain words", () => {
    on("MacIntel");
    expect(
      errorText("Could not save /a.md: No space left on device (os error 28)"),
    ).toBe("Could not save /a.md: the disk is full. Free some space, then try again.");
    expect(
      errorText("Could not save /Volumes/cd/a.md: Read-only file system (os error 30)"),
    ).toBe(
      "Could not save /Volumes/cd/a.md: the disk or folder is read-only. Save to another folder instead.",
    );
    expect(errorText("Could not read /notes: Is a directory (os error 21)")).toBe(
      "Could not read /notes: it is a folder, not a file. Choose a file inside it.",
    );
    // On Windows 5 is "access denied"; elsewhere it is an I/O error.
    expect(errorText("Could not read /a.md: Input/output error (os error 5)")).toBe(
      "Could not read /a.md: the disk could not be read or written. Check that the drive is still connected, then try again.",
    );
  });

  it("names a path through a file, too many open files and a link loop", () => {
    on("Linux x86_64");
    expect(errorText("Could not save /a.md/b.md: Not a directory (os error 20)")).toBe(
      "Could not save /a.md/b.md: part of its path is a file, not a folder. Check the path, then try again.",
    );
    expect(errorText("Could not read /a.md: Too many open files (os error 24)")).toBe(
      "Could not read /a.md: too many files are open. Close some tabs or restart Ashlr MD, then try again.",
    );
    expect(
      errorText(
        "Could not read /l/a.md: Too many levels of symbolic links (os error 40)",
      ),
    ).toBe(
      "Could not read /l/a.md: its path has a symbolic link that points back to itself. Fix or remove the link, then try again.",
    );
  });

  it("reads the errno numbers past 34 as macOS or Linux numbers them", () => {
    const long =
      "Could not save /a.md: its name or path is too long. Use a shorter name or a folder nearer the top of the disk.";
    const quota =
      "Could not save /a.md: your disk quota is used up. Delete files you no longer need, or save to another disk.";
    const stale =
      "Could not read /net/a.md: the drive or network share is not available. Reconnect the drive or network share, then try again.";
    on("MacIntel");
    expect(errorText("Could not save /a.md: File name too long (os error 63)")).toBe(
      long,
    );
    expect(errorText("Could not save /a.md: Disc quota exceeded (os error 69)")).toBe(
      quota,
    );
    expect(
      errorText("Could not read /net/a.md: Stale NFS file handle (os error 70)"),
    ).toBe(stale);
    expect(
      errorText(
        "Could not read /l/a.md: Too many levels of symbolic links (os error 62)",
      ),
    ).toContain("symbolic link that points back to itself");
    // On macOS 36 is EINPROGRESS, not a long name: shown as thrown.
    const mac36 = "Could not save /a.md: Operation now in progress (os error 36)";
    expect(errorText(mac36)).toBe(mac36);
    on("Linux x86_64");
    expect(errorText("Could not save /a.md: File name too long (os error 36)")).toBe(
      long,
    );
    expect(errorText("Could not save /a.md: Disk quota exceeded (os error 122)")).toBe(
      quota,
    );
    expect(
      errorText("Could not read /net/a.md: Stale file handle (os error 116)"),
    ).toBe(stale);
    // On Linux 63 is ENOSR: shown as thrown.
    const linux63 = "Could not save /a.md: Out of streams resources (os error 63)";
    expect(errorText(linux63)).toBe(linux63);
  });

  it("names an ejected drive, a lost network share and a bad name on Windows", () => {
    on("Win32");
    const gone =
      "the drive or network share is not available. Reconnect the drive or network share, then try again.";
    expect(
      errorText("Could not read E:\\a.md: The device is not ready. (os error 21)"),
    ).toBe(`Could not read E:\\a.md: ${gone}`);
    for (const code of [53, 64, 67]) {
      expect(
        errorText(
          `Could not save \\\\srv\\s\\a.md: The network path was not found. (os error ${code})`,
        ),
      ).toContain(gone);
    }
    expect(
      errorText(
        "Could not save C:\\a?.md: The filename, directory name, or volume label syntax is incorrect. (os error 123)",
      ),
    ).toBe(
      'Could not save C:\\a?.md: its name has characters Windows does not allow (\\ / : * ? " < > |). Rename it without them, then try again.',
    );
    expect(
      errorText(
        "Could not save C:\\a.md: The filename or extension is too long. (os error 206)",
      ),
    ).toContain("its name or path is too long");
    expect(
      errorText(
        "Could not save C:\\a.md: The requested operation cannot be performed on a file with a user-mapped section open. (os error 1224)",
      ),
    ).toContain("another app has it open and locked");
    // 20 and 24 are other errors on Windows: shown as thrown.
    const raw =
      "Could not read C:\\a.md: The system cannot find the device specified. (os error 20)";
    expect(errorText(raw)).toBe(raw);
  });

  it("keeps what the backend says around a reason in brackets", () => {
    on("MacIntel");
    expect(
      errorText(
        "Could not save /a.md: could not check whether a file is there again (Permission denied (os error 13)), so nothing was written",
      ),
    ).toBe(
      "Could not save /a.md: could not check whether a file is there again (you do not have permission), so nothing was written. Give yourself access (in a terminal: `chmod u+rw` and the file's path), then try again.",
    );
  });

  it("rewrites a bare OS reason and a path that holds a colon", () => {
    on("MacIntel");
    expect(errorText("No such file or directory (os error 2)")).toBe(
      "it is not there (moved, renamed or deleted). Check where it is now, then try again.",
    );
    expect(
      errorText("Could not read /n/a: b.md: No such file or directory (os error 2)"),
    ).toBe(
      "Could not read /n/a: b.md: it is not there (moved, renamed or deleted). Check where it is now, then try again.",
    );
  });

  it("shows anything else as thrown, without an `Error:` prefix", () => {
    on("MacIntel");
    expect(errorText("Switch to Read view before exporting.")).toBe(
      "Switch to Read view before exporting.",
    );
    expect(errorText(new Error("Disk full"))).toBe("Disk full");
    expect(
      errorText(
        new Error("Could not save /a.md: No space left on device (os error 28)"),
      ),
    ).toBe("Could not save /a.md: the disk is full. Free some space, then try again.");
    const again =
      "Could not read /a.md: Resource temporarily unavailable (os error 35)";
    expect(errorText(again)).toBe(again);
    expect(errorText(42)).toBe("42");
  });
});

describe("listenError", () => {
  it("names what stopped being listened for, why, and the restart fix", () => {
    on("MacIntel");
    expect(listenError("file changes", new Error("watcher failed"))).toBe(
      "Could not listen for file changes: watcher failed. Restart Ashlr MD to try again.",
    );
  });

  it("rewrites an OS reason, so a dropped-file listen says it in plain words", () => {
    on("MacIntel");
    // The OS-mapped reason keeps its own fix step; the restart step follows
    // on its own sentence (no double period).
    expect(listenError("dropped files", "Permission denied (os error 13)")).toBe(
      "Could not listen for dropped files: you do not have permission. Give yourself access (in a terminal: `chmod u+rw` and the file's path), then try again. Restart Ashlr MD to try again.",
    );
  });
});

describe("launchOpenError", () => {
  it("names both jobs the launch open does, and the manual fix", () => {
    on("MacIntel");
    expect(launchOpenError(new Error("boom"))).toBe(
      "Could not restore your files or listen for file opens: boom. Open them again with File > Open.",
    );
  });
});

describe("commandError", () => {
  it("names the command title in quotes, then the reason", () => {
    on("MacIntel");
    expect(commandError("Copy as HTML", new Error("no markdown-body"))).toBe(
      'Could not run "Copy as HTML": no markdown-body',
    );
    // An OS reason is rewritten just like errorText's.
    expect(commandError("Export PDF", "No such file or directory (os error 2)")).toBe(
      'Could not run "Export PDF": it is not there (moved, renamed or deleted). Check where it is now, then try again.',
    );
  });

  it("keeps the reason's own fix step without a double period", () => {
    on("MacIntel");
    expect(launchOpenError("No such file or directory (os error 2)")).toBe(
      "Could not restore your files or listen for file opens: it is not there (moved, renamed or deleted). Check where it is now, then try again. Open them again with File > Open.",
    );
  });
});

describe("readErrorReason", () => {
  it("drops the backend's lead-in, which the toast already says", () => {
    on("MacIntel");
    expect(
      readErrorReason(
        "/n/a.md",
        "Could not read /n/a.md: Permission denied (os error 13)",
      ),
    ).toBe(
      "you do not have permission. Give yourself access (in a terminal: `chmod u+rw` and the file's path), then try again.",
    );
    expect(
      readErrorReason("/n/a.md", "Could not read /n/a.md: it is not a regular file"),
    ).toBe("it is not a regular file");
    // Another path, or no lead-in: all of it is kept.
    expect(readErrorReason("/n/a.md", "document changed while it was opening")).toBe(
      "document changed while it was opening",
    );
  });

  it("gives the default-app banner the plain reason and next step, not the OS's words", () => {
    // DefaultHandlerBanner shows errorText(e) for a thrown Error or a string.
    const asError = errorText(
      new Error("Could not set the default app: Permission denied (os error 13)"),
    );
    expect(asError).toContain("you do not have permission");
    expect(asError).not.toContain("os error");
    expect(errorText("helper failed")).toBe("helper failed");
  });
});
