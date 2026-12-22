/**
 * The text shown for a failed file operation. The backend's reason used to
 * be shown as the OS wrote it (`No such file or directory (os error 2)`);
 * the common ones now say why in plain words and what to do next.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clipboardError,
  commandError,
  errorText,
  failureText,
  launchOpenError,
  listenError,
  readErrorReason,
} from "./errorText";

function on(platform: string): void {
  vi.stubGlobal("navigator", { platform, userAgent: "" });
}

afterEach(() => vi.unstubAllGlobals());

describe("errorText", () => {
  it("explains busy files, symlink loops and unreachable network drives", () => {
    on("MacIntel");
    expect(errorText("Could not save /a.md: Resource busy (os error 16)")).toBe(
      "Could not save /a.md: another app has it open and locked. Close it there, then try again.",
    );
    expect(
      errorText(
        "Could not read /a.md: Too many levels of symbolic links (os error 62)",
      ),
    ).toContain("points back at itself");
    expect(
      errorText("Could not read /Volumes/s/a.md: Operation timed out (os error 60)"),
    ).toBe(
      "Could not read /Volumes/s/a.md: the network drive or shared folder did not answer. Reconnect to it, or copy the file to your Desktop, then try again.",
    );
    on("Linux x86_64");
    expect(
      errorText(
        "Could not read /a.md: Too many levels of symbolic links (os error 40)",
      ),
    ).toContain("points back at itself");
    expect(
      errorText("Could not read /mnt/a.md: Stale file handle (os error 116)"),
    ).toContain("did not answer");
    on("Win32");
    expect(
      errorText(
        "Could not read \\\\h\\s\\a.md: The network path was not found. (os error 53)",
      ),
    ).toContain("did not answer");
  });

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
    expect(
      errorText("Could not read /a.md: Input/output error (os error 5)"),
    ).toContain("the disk could not be read or written");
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
    expect(errorText("Could not read /a.md: Odd failure (os error 9999)")).toBe(
      "Could not read /a.md: Odd failure (os error 9999)",
    );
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
      'Could not run "Copy as HTML": no markdown-body. Try it again, or restart Ashlr MD if it keeps failing.',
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

describe("errorText: more of the OS's failures", () => {
  it("explains the rarer errors with a next step on mac and Linux", () => {
    on("Linux x86_64");
    const cases: [number, string][] = [
      [5, "the disk could not be read or written"],
      [20, "part of the path is a file, not a folder"],
      [24, "too many files are open at once"],
      [36, "the file name or path is too long"],
      [122, "your disk quota is used up"],
    ];
    for (const [code, reason] of cases) {
      const text = errorText(
        `Could not save /n/a.md: Some OS words (os error ${code})`,
      );
      expect(text).toContain(`Could not save /n/a.md: ${reason}`);
      expect(text).not.toContain("os error");
      expect(text).toMatch(/\.$/);
    }
    on("MacIntel");
    expect(
      errorText("Could not save /n/a.md: File name too long (os error 63)"),
    ).toContain("the file name or path is too long");
    expect(
      errorText("Could not save /n/a.md: Disk quota exceeded (os error 69)"),
    ).toContain("your disk quota is used up");
  });

  it("explains the Windows ones, and leaves a code it does not know as thrown", () => {
    on("Win32");
    expect(
      errorText("Could not save C:\\a.md: Too many open files. (os error 4)"),
    ).toContain("too many files are open at once");
    expect(
      errorText("Could not save C:\\a?.md: The filename is incorrect. (os error 123)"),
    ).toContain("a character Windows does not allow");
    expect(
      errorText("Could not save C:\\a.md: Path too long. (os error 206)"),
    ).toContain("too long");
    const odd = "Could not save C:\\a.md: Weird (os error 9999)";
    expect(errorText(odd)).toBe(odd);
  });
});

describe("failureText", () => {
  it("adds the next step after a reason that has none", () => {
    expect(failureText(new Error("html-to-docx exploded."), "Retry.")).toBe(
      "html-to-docx exploded. Retry.",
    );
    expect(failureText("boom", "Retry, or choose another folder.")).toBe(
      "boom. Retry, or choose another folder.",
    );
  });

  it("leaves an OS failure to its own fix", () => {
    on("MacIntel");
    const text = failureText(
      "Could not write /a.md: No space left on device (os error 28)",
      "Retry.",
    );
    expect(text).toContain("the disk is full");
    expect(text).toContain("Free some space");
    expect(text).not.toContain("Retry.");
  });
});

// A refused copy says why and what to do next.
describe("clipboardError", () => {
  it("tells the user to focus the window when copying was not allowed", () => {
    expect(clipboardError(new Error("NotAllowedError: write not allowed"))).toBe(
      "Couldn't copy to the clipboard: NotAllowedError: write not allowed. Click the window to focus it, then copy again.",
    );
    expect(clipboardError(new Error("Permission denied"))).toContain(
      "Click the window to focus it, then copy again.",
    );
  });

  it("tells the user to copy the text themselves for any other failure", () => {
    expect(clipboardError(new Error("clipboard is busy"))).toBe(
      "Couldn't copy to the clipboard: clipboard is busy. Select the text and copy it yourself.",
    );
    expect(clipboardError("wat")).toContain("Select the text and copy it yourself.");
  });
});
