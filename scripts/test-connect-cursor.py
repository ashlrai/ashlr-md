#!/usr/bin/env python3
"""Tests for scripts/connect-cursor.py. No network and no real home directory."""

from __future__ import annotations

import ast
import json
import stat
import tempfile
import unittest
from pathlib import Path

from importlib.machinery import SourceFileLoader


ROOT = Path(__file__).resolve().parents[1]
connect_cursor = SourceFileLoader(
    "connect_cursor", str(ROOT / "scripts" / "connect-cursor.py")
).load_module()


class ConnectCursorTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="md-cursor-")
        self.home = Path(self.tmp.name)
        self.bin = self.home / "bin" / "mdopener-mcp"
        self.bin.parent.mkdir()
        self.bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        self.bin.chmod(self.bin.stat().st_mode | stat.S_IEXEC)
        self.which = lambda name: str(self.bin) if name == "mdopener-mcp" else None

    def tearDown(self):
        self.tmp.cleanup()

    def cfg_path(self):
        return self.home / ".cursor" / "mcp.json"

    def test_creates_config_when_missing(self):
        written = connect_cursor.connect(self.home, self.which)
        self.assertEqual(written, str(self.cfg_path()))
        data = json.loads(self.cfg_path().read_text(encoding="utf-8"))
        self.assertEqual(data["mcpServers"]["ashlr-md"]["command"], str(self.bin))
        self.assertEqual(data["mcpServers"]["ashlr-md"]["args"], [])

    def test_keeps_other_servers(self):
        self.cfg_path().parent.mkdir()
        self.cfg_path().write_text(
            json.dumps({"mcpServers": {"other": {"command": "other"}}}) + "\n",
            encoding="utf-8",
        )
        connect_cursor.connect(self.home, self.which)
        data = json.loads(self.cfg_path().read_text(encoding="utf-8"))
        self.assertEqual(data["mcpServers"]["other"]["command"], "other")
        self.assertEqual(data["mcpServers"]["ashlr-md"]["command"], str(self.bin))

    def test_invalid_json_is_left_unchanged(self):
        self.cfg_path().parent.mkdir()
        original = "{ not json\n"
        self.cfg_path().write_text(original, encoding="utf-8")
        with self.assertRaises(SystemExit) as ctx:
            connect_cursor.connect(self.home, self.which)
        msg = str(ctx.exception)
        self.assertIn("not valid JSON", msg)
        self.assertIn("python3 -m json.tool", msg)
        self.assertEqual(self.cfg_path().read_text(encoding="utf-8"), original)

    def test_non_object_json_and_mcp_servers_errors_are_actionable(self):
        self.cfg_path().parent.mkdir()
        self.cfg_path().write_text("[1, 2]\n", encoding="utf-8")
        with self.assertRaises(SystemExit) as ctx:
            connect_cursor.connect(self.home, self.which)
        msg = str(ctx.exception)
        self.assertIn("must be a JSON object", msg)
        self.assertIn("got list", msg)
        self.assertIn("python3 scripts/connect-cursor.py", msg)

        self.cfg_path().write_text(json.dumps({"mcpServers": []}) + "\n", encoding="utf-8")
        with self.assertRaises(SystemExit) as ctx:
            connect_cursor.connect(self.home, self.which)
        msg = str(ctx.exception)
        self.assertIn("mcpServers", msg)
        self.assertIn("got list", msg)
        self.assertIn("nothing was written", msg)

    def test_existing_other_binary_is_left_in_place(self):
        other = self.home / "bin" / "custom-mcp"
        other.write_text("#!/bin/sh\n", encoding="utf-8")
        self.cfg_path().parent.mkdir()
        original = json.dumps({"mcpServers": {"ashlr-md": {"command": str(other)}}}) + "\n"
        self.cfg_path().write_text(original, encoding="utf-8")
        with self.assertRaises(SystemExit) as ctx:
            connect_cursor.connect(self.home, self.which)
        msg = str(ctx.exception)
        self.assertIn(str(self.cfg_path()), msg)
        self.assertIn(str(other), msg)
        self.assertIn("python3 scripts/connect-cursor.py", msg)
        self.assertEqual(self.cfg_path().read_text(encoding="utf-8"), original)

    def test_missing_old_binary_is_replaced(self):
        self.cfg_path().parent.mkdir()
        self.cfg_path().write_text(
            json.dumps({"mcpServers": {"ashlr-md": {"command": "/missing/mdopener-mcp"}}}) + "\n",
            encoding="utf-8",
        )
        connect_cursor.connect(self.home, self.which)
        data = json.loads(self.cfg_path().read_text(encoding="utf-8"))
        self.assertEqual(data["mcpServers"]["ashlr-md"]["command"], str(self.bin))

    def test_missing_cli_writes_nothing(self):
        with self.assertRaises(SystemExit) as ctx:
            connect_cursor.connect(self.home, lambda _name: None)
        msg = str(ctx.exception)
        self.assertIn("SKIP_APP_BUILD=1 bash scripts/install.sh", msg)
        self.assertIn("python3 scripts/connect-cursor.py", msg)
        self.assertFalse(self.cfg_path().exists())

    def test_unreadable_config_reports_actionable_error_without_traceback(self):
        # A directory at ~/.cursor/mcp.json cannot be read as a file.
        self.cfg_path().mkdir(parents=True)
        import io
        from contextlib import redirect_stderr

        stderr = io.StringIO()
        with redirect_stderr(stderr):
            code = connect_cursor.main([], home=self.home, which=self.which)
        self.assertEqual(code, 1)
        out = stderr.getvalue()
        self.assertIn("Could not read", out)
        self.assertIn("ls -l", out)
        self.assertNotIn("Traceback", out)

    def test_unexpected_error_hides_traceback_by_default_and_shows_under_debug(self):
        import io
        from contextlib import redirect_stderr

        def boom(_name: str) -> str | None:
            raise RuntimeError("boom-internal")

        stderr_default = io.StringIO()
        with redirect_stderr(stderr_default):
            code = connect_cursor.main([], home=self.home, which=boom)
        self.assertEqual(code, 1)
        msg = stderr_default.getvalue()
        self.assertIn("RuntimeError: boom-internal", msg)
        self.assertIn("--debug", msg)
        self.assertNotIn("Traceback", msg)

        stderr_debug = io.StringIO()
        with redirect_stderr(stderr_debug):
            code = connect_cursor.main(["--debug"], home=self.home, which=boom)
        self.assertEqual(code, 1)
        self.assertIn("Traceback (most recent call last):", stderr_debug.getvalue())
        self.assertIn("boom-internal", stderr_debug.getvalue())

    def test_help_and_unknown_argument(self):
        import io
        from contextlib import redirect_stderr, redirect_stdout

        stdout = io.StringIO()
        with redirect_stdout(stdout):
            code = connect_cursor.main(["--help"])
        self.assertEqual(code, 0)
        self.assertIn("--debug", stdout.getvalue())

        stderr = io.StringIO()
        with redirect_stderr(stderr):
            code = connect_cursor.main(["--bogus"])
        self.assertEqual(code, 2)
        self.assertIn("unknown argument `--bogus`", stderr.getvalue())
        self.assertIn("--help", stderr.getvalue())


    def test_module_level_code_runs_on_python_3_9(self):
        # macOS ships Python 3.9 as /usr/bin/python3. `from __future__ import
        # annotations` defers annotations only, so a `X | None` union in a
        # module-level assignment raises TypeError on import there.
        source = (ROOT / "scripts" / "connect-cursor.py").read_text(encoding="utf-8")
        for node in ast.parse(source).body:
            if isinstance(node, ast.Assign):
                for sub in ast.walk(node.value):
                    if isinstance(sub, ast.BinOp) and isinstance(sub.op, ast.BitOr):
                        self.fail(f"line {sub.lineno}: use Optional/Union, not `|`")


if __name__ == "__main__":
    unittest.main()
