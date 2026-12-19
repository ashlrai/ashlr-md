#!/usr/bin/env python3
"""Merge the ashlr-md MCP server into Cursor's user mcp.json.

Finds mdopener-mcp on PATH. Creates ~/.cursor/mcp.json when it is missing.
Leaves the file untouched when it is not a JSON object, when mcpServers is
not an object, or when ashlr-md already points at a different program that
still exists.
"""

from __future__ import annotations

import json
import shutil
import sys
import traceback
from collections.abc import Callable
from pathlib import Path
from typing import Optional

# Optional, not `str | None`: this alias is evaluated at import time, and the
# `|` form needs Python 3.10. macOS ships Python 3.9 as /usr/bin/python3, the
# interpreter the documented `python3 scripts/connect-cursor.py` often finds.
Which = Callable[[str], Optional[str]]

HELP = """Usage: python3 scripts/connect-cursor.py [--debug] [--help]

Merge the ashlr-md MCP server into ~/.cursor/mcp.json.

Flags:
  --debug    Show full Python stack traces on unexpected errors (hidden by default)
  --help     Print this help and exit
"""


def connect(home: Path, which: Which = shutil.which) -> str:
    command = which("mdopener-mcp")
    if not command:
        raise SystemExit(
            "mdopener-mcp is not on PATH, so Cursor cannot launch the MCP server. "
            "From a checkout run: SKIP_APP_BUILD=1 bash scripts/install.sh "
            "(or add ~/.local/bin to PATH), then re-run: python3 scripts/connect-cursor.py"
        )
    path = home / ".cursor" / "mcp.json"
    cfg: object = {}
    if path.exists():
        try:
            raw = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            raise SystemExit(
                f"Could not read {path}: {exc}. Nothing was written. "
                f"Check that it is a readable UTF-8 file (`ls -l {path}`), "
                "fix its permissions or encoding, then re-run: python3 scripts/connect-cursor.py"
            ) from exc
        try:
            cfg = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise SystemExit(
                f"{path} is not valid JSON ({exc}), so nothing was written. "
                f"Inspect it with `python3 -m json.tool {path}`, fix the syntax error, "
                "then re-run: python3 scripts/connect-cursor.py"
            ) from exc
    if not isinstance(cfg, dict):
        raise SystemExit(
            f"{path} must be a JSON object (for example `{{}}`), got {type(cfg).__name__}; "
            f"nothing was written. Fix the top-level value in {path}, "
            "then re-run: python3 scripts/connect-cursor.py"
        )
    servers = cfg.get("mcpServers", {})
    if not isinstance(servers, dict):
        raise SystemExit(
            f"{path} key `mcpServers` must be a JSON object (for example `{{\"mcpServers\": {{}}}}`), "
            f"got {type(servers).__name__}; nothing was written. Fix `mcpServers` in {path}, "
            "then re-run: python3 scripts/connect-cursor.py"
        )
    existing = servers.get("ashlr-md")
    if isinstance(existing, dict):
        old = existing.get("command")
        if isinstance(old, str) and old and old != command and Path(old).exists():
            raise SystemExit(
                f"ashlr-md in {path} already runs {old}, which still exists; nothing was written. "
                f"Remove that entry from {path} to switch it to {command}, "
                "then re-run: python3 scripts/connect-cursor.py"
            )
    servers["ashlr-md"] = {"command": command, "args": []}
    cfg["mcpServers"] = servers
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
    except OSError as exc:
        raise SystemExit(
            f"Could not write {path}: {exc}. Check that {path.parent} is writable "
            f"(`ls -ld {path.parent}`) and you have free disk space, "
            "then re-run: python3 scripts/connect-cursor.py"
        ) from exc
    return str(path)


def main(argv: list[str] | None = None, *, home: Path | None = None, which: Which = shutil.which) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    debug = False
    for arg in args:
        if arg in ("-h", "--help"):
            print(HELP, end="")
            return 0
        if arg == "--debug":
            debug = True
        else:
            print(
                f"connect-cursor: unknown argument `{arg}`. "
                "Run `python3 scripts/connect-cursor.py --help` for usage.",
                file=sys.stderr,
            )
            return 2
    try:
        print(connect(Path.home() if home is None else home, which))
        return 0
    except SystemExit as exc:
        if isinstance(exc.code, str) and exc.code:
            print(exc.code, file=sys.stderr)
            return 1
        return exc.code if isinstance(exc.code, int) else 1
    except Exception as exc:
        if debug:
            traceback.print_exc()
        else:
            print(
                f"connect-cursor: unexpected error ({type(exc).__name__}: {exc}). "
                "Re-run with `python3 scripts/connect-cursor.py --debug` for a stack trace.",
                file=sys.stderr,
            )
        return 1


if __name__ == "__main__":
    sys.exit(main())
