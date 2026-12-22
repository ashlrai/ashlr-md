#!/usr/bin/env python3
"""Source-only documentation contracts. Run from any directory with Python 3.

A failure names the file and section to edit. Tracebacks are hidden; pass
--debug to see them.
"""

import io
import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# A long flag such as --json; not a dash inside a word, and not a bare `--` separator.
FLAG = re.compile(r'(?<![\w-])--[a-z][a-z-]*')


MCP_LIB = 'src-tauri/bins/mdopener-mcp/src/lib.rs'
MCP_MAIN = 'src-tauri/bins/mdopener-mcp/src/main.rs'
HELP_START = 'const HELP: &str = "'
TOOLS_FIX = 'Make the table rows match tool_registry() in ' + MCP_LIB + ', in the same order.'


def section(text, start, end, path):
    """The text between two markers, or a failure that names the missing marker."""
    if start not in text:
        raise AssertionError(
            f'{path} no longer contains {start!r}, which this check reads from. '
            f'Put it back in {path}, or update scripts/check-docs.py if it was renamed on purpose.')
    rest = text.split(start, 1)[1]
    # A missing end marker would silently stretch the section to the end of
    # the file, so a reworded sentence could hide drift instead of failing.
    if end not in rest:
        raise AssertionError(
            f'{path} no longer contains {end!r} after {start!r}, which this check reads up to. '
            f'Put it back in {path}, or update scripts/check-docs.py if it was renamed on purpose.')
    return rest.split(end, 1)[0]


def read(path):
    try:
        return (ROOT / path).read_text(encoding="utf-8")
    except FileNotFoundError:
        raise AssertionError(
            f'{path} is missing. Restore it with: git checkout -- {path} '
            '(or update scripts/check-docs.py if it moved).') from None


def tool_names(source):
    registry = section(source, 'pub fn tool_registry()', '\n///', MCP_LIB)
    names = re.findall(r'^\s+name: "([a-z_]+)",', registry, re.M)
    if not names:
        raise AssertionError(
            f'No `name: "..."` entries found in tool_registry() in {MCP_LIB}. '
            'Update the pattern in tool_names() in scripts/check-docs.py if the registry changed shape.')
    return names


def tool_rows(guide):
    rows = section(guide, '## MCP tool reference', '## Resources reference', 'docs/AGENTS.md')
    return re.findall(r'^\| `([a-z_]+)` \|', rows, re.M)


def help_command_keys(help_text):
    """Command keys from the mdopener-mcp HELP usage lines.

    "mdopener-mcp doctor --fix [--apply]" becomes "doctor --fix", the bare
    "mdopener-mcp" line (serve on stdio) becomes "serve".
    """
    keys = []
    for line in help_text.splitlines():
        if not line.startswith('    mdopener-mcp'):
            continue
        command = re.split(r' {2,}', line.strip())[0]
        keys.append(command_key(command))
    return keys


def command_key(command):
    command = command.replace('`', '').strip()
    command = re.sub(r'^mdopener-mcp\s*', '', command)
    command = command.split('[', 1)[0].strip()
    return command or 'serve'


class DocumentationContracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.guide = read('docs/AGENTS.md')
        cls.server = read(MCP_LIB)

    def test_tool_catalog_and_order(self):
        names = tool_names(self.server)
        self.assertEqual(tool_rows(self.guide), names,
                         'The "MCP tool reference" table in docs/AGENTS.md is out of date. ' + TOOLS_FIX)
        self.assertIn(f'exposes **{len(names)}** tools', self.guide,
                      f'docs/AGENTS.md states the wrong tool count. Change it to "exposes **{len(names)}** tools".')

    def test_detects_missing_extra_duplicate_and_reordered_tools(self):
        rows = re.findall(r'^\| `[a-z_]+` \|.*$', self.guide, re.M)[:len(tool_names(self.server))]
        table = '\n'.join(rows)
        for changed in (rows[:-1], rows + [rows[0]], rows[::-1],
                        [row.replace('`open_file`', '`obsolete_tool`') for row in rows]):
            with self.subTest(table=changed):
                mutated = self.guide.replace(table, '\n'.join(changed))
                self.assertNotEqual(tool_rows(mutated), tool_names(self.server))

    def test_cli_usage_matches_help(self):
        help_text = section(read(MCP_MAIN), HELP_START, '\nOther arguments', MCP_MAIN)
        commands = []
        for line in help_text.splitlines():
            if line.startswith('    mdopener-mcp '):
                command = re.split(r' {2,}', line.strip())[0]
                if command != 'mdopener-mcp':
                    commands.append(command)
        self.assertGreaterEqual(len(commands), 6, f'HELP in {MCP_MAIN} lists fewer commands than expected.')
        usage = section(self.guide, '## The `mdopener-mcp` CLI', '### Frontend', 'docs/AGENTS.md')
        documented = re.findall(r'^(mdopener-mcp .+)$', usage, re.M)
        self.assertCountEqual(
            documented, commands,
            'The usage block under "The `mdopener-mcp` CLI" in docs/AGENTS.md is out of date. '
            f'Make it list the same commands as HELP in {MCP_MAIN}.')

    def test_readme_flags_match_help(self):
        # Long flags from both CLIs' HELP text must equal the flags in the README's
        # "Commands and flags" section: no undocumented flag, no flag that does not exist.
        # The register example after HELP's "Register it" line is not a flag of ours.
        flags = set()
        for path in ('src-tauri/bins/mdopen/src/main.rs', MCP_MAIN):
            help_text = section(read(path), HELP_START, '";\n', path)
            help_text = re.split(r'\nRegister it with', help_text, maxsplit=1)[0]
            flags.update(FLAG.findall(help_text))
        table = section(read('README.md'), '## Commands and flags', '\n## ', 'README.md')
        self.assertGreaterEqual(len(flags), 10, 'The HELP texts list fewer flags than expected.')
        self.assertEqual(
            set(FLAG.findall(table)), flags,
            'The "Commands and flags" section of README.md is out of date (first set: README, second: HELP). '
            'Add each missing flag there and delete each one HELP no longer has.')

    def test_full_agent_manual_flags_match_help(self):
        manual = read('llms-full.txt')
        for binary, heading in [('mdopen', 'Open a file'), ('mdopener-mcp', 'JSON commands')]:
            with self.subTest(binary=binary):
                path = f'src-tauri/bins/{binary}/src/main.rs'
                help_text = section(read(path), HELP_START, '";\n', path)
                help_text = help_text.split('\nRegister it with', 1)[0]
                documented = section(manual, f'## {heading}\n', '\n## ', 'llms-full.txt')
                expected = set(FLAG.findall(help_text))
                self.assertIn('--debug', expected, f'HELP in {path} no longer lists --debug.')
                self.assertEqual(
                    set(FLAG.findall(documented)), expected,
                    f'The "{heading}" section of llms-full.txt is out of date (first set: llms-full.txt, '
                    f'second: HELP in {path}). Edit the section, then run: cp llms.txt llms-full.txt landing/')

    def test_readme_lists_every_cli_command(self):
        # Every mdopener-mcp command in HELP must have a row in the README's
        # "Commands and flags" table, and the table must not list one HELP lacks.
        source = help_command_keys(section(read(MCP_MAIN), HELP_START, '\n";', MCP_MAIN))
        self.assertIn('serve', source)
        self.assertIn('doctor --fix', source)
        commands = section(read('README.md'), '## Commands and flags', '\n## ', 'README.md')
        table = section(commands, '**`mdopener-mcp`**', 'Other arguments', 'README.md')
        rows = re.findall(r'^\| (`[^|]+?) \|', table, re.M)
        documented = []
        for cell in rows:
            for span in re.findall(r'`([^`]+)`', cell):
                for part in span.split(', '):
                    documented.append(command_key(part))
        self.assertCountEqual(
            documented, source,
            'The `mdopener-mcp` table under "Commands and flags" in README.md is out of date. '
            f'Give every command in HELP in {MCP_MAIN} one row, and delete rows for removed commands.')

    def test_readme_lists_every_mcp_tool(self):
        # Each tool in tool_registry() must appear in the README's "MCP tools"
        # table in the same order, and the table must not name a removed tool.
        tools = section(read('README.md'), '## MCP tools', '\n## ', 'README.md')
        self.assertEqual(re.findall(r'^\| `([a-z_]+)` \|', tools, re.M), tool_names(self.server),
                         'The "MCP tools" table in README.md is out of date. ' + TOOLS_FIX)

    def test_drift_check_detects_missing_and_extra_entries(self):
        names = tool_names(self.server)
        tools = section(read('README.md'), '## MCP tools', '\n## ', 'README.md')
        rows = re.findall(r'^\| `[a-z_]+` \|.*$', tools, re.M)
        for changed in (rows[:-1], rows + ['| `obsolete_tool` | Gone |']):
            with self.subTest(rows=len(changed)):
                found = re.findall(r'^\| `([a-z_]+)` \|', '\n'.join(changed), re.M)
                self.assertNotEqual(found, names)

    def test_get_started_has_five_steps_or_fewer(self):
        started = section(read('README.md'), '## Get started', '\n## ', 'README.md')
        steps = re.split(r'^\d+\. \*\*', started, flags=re.M)[1:]
        self.assertGreaterEqual(
            len(steps), 1, '"Get started" in README.md has no numbered steps of the form "1. **Title**".')
        self.assertLessEqual(len(steps), 5, '"Get started" in README.md has more than five steps. Merge or cut some.')
        for step in steps:
            with self.subTest(step=step.split('**', 1)[0]):
                self.assertIn('You should see', step,
                              'This "Get started" step in README.md does not say what the reader should see. '
                              'Add a "You should see ..." sentence to it.')

    def test_release_runbook_names_full_ci_jobs(self):
        workflow = read('.github/workflows/ci.yml')
        runbook = read('docs/RELEASING.md')
        jobs = re.findall(r'^    name: (.+ full suite[^\n]*)$', workflow, re.M)
        self.assertTrue(jobs, 'No job named "... full suite" is left in .github/workflows/ci.yml. '
                              'Update this check in scripts/check-docs.py if the jobs were renamed.')
        for job in jobs:
            with self.subTest(job=job):
                self.assertIn(f'`{job}`', runbook,
                              f'docs/RELEASING.md does not name this CI job. Add `{job}` to its list of full-suite jobs.')

    def test_frontend_event_inventory(self):
        actual = []
        for path in sorted((ROOT / 'src/mcp/handlers').glob('*.ts')):
            actual += [(event, path.name) for event in re.findall(
                r'return listen<[^>]+>\("(mcp://[^\"]+)"', path.read_text(encoding="utf-8"))]
        self.assertGreater(len(actual), 0, 'No `listen<...>("mcp://...")` call found in src/mcp/handlers/*.ts.')
        documented = re.findall(r'^\| `(mcp://[^`]+)` \| `([^`]+)` \|', self.guide, re.M)
        self.assertCountEqual(
            documented, actual,
            'The frontend event table in docs/AGENTS.md is out of date. '
            'Give each event one row with the file in src/mcp/handlers/ that listens for it.')
        bridge = read('src/mcp/bridge.ts').split(' * ## Architecture', 1)[0]
        self.assertCountEqual(
            re.findall(r'^ \*     - `(mcp://[^`]+)`', bridge, re.M), [event for event, _ in actual],
            'The event list in the header comment of src/mcp/bridge.ts is out of date. '
            'List each event the handlers in src/mcp/handlers/ listen for.')

    def test_one_click_setup_matches_buttons(self):
        ui = read('src/components/settings/sections/McpSection.tsx')
        buttons = re.findall(r'^\s+(Connect to [^<\n]+)\n\s*</button>', ui, re.M)
        self.assertGreater(len(buttons), 0, 'No "Connect to ..." button found in McpSection.tsx.')
        setup = section(read('README.md'), '## One-click agent setup', '## Download', 'README.md')
        self.assertCountEqual(
            re.findall(r'\*\*(Connect to [^*]+)\*\*', setup), buttons,
            '"One-click agent setup" in README.md is out of date. '
            'Name each button in src/components/settings/sections/McpSection.tsx once, in bold.')
        for button in buttons:
            self.assertIn(f'**{button}**', self.guide, f'docs/AGENTS.md does not mention the **{button}** button. Add it.')

    def test_root_quality_commands_exist(self):
        scripts = json.loads(read('package.json'))['scripts']
        commands = set()
        for name in ('README.md', 'CONTRIBUTING.md'):
            commands.update(re.findall(r'^bun run ([a-z:-]+)\b', read(name), re.M))
        self.assertTrue(commands, 'No `bun run <script>` line found in README.md or CONTRIBUTING.md.')
        for command in sorted(commands):
            with self.subTest(command=command):
                self.assertIn(command, scripts,
                              f'README.md or CONTRIBUTING.md says `bun run {command}`, but package.json has no such '
                              'script. Fix the command in the doc, or add the script.')

    def test_a_moved_heading_or_file_says_what_to_restore(self):
        with self.assertRaises(AssertionError) as moved:
            section('# Title\n', '## MCP tools', '\n## ', 'README.md')
        self.assertIn("README.md no longer contains '## MCP tools'", str(moved.exception))
        self.assertIn('Put it back in README.md, or update scripts/check-docs.py', str(moved.exception))
        with self.assertRaises(AssertionError) as reworded:
            section('**`mdopener-mcp`**\n| row |\nUnknown arguments...\n', '**`mdopener-mcp`**',
                    'Other arguments', 'README.md')
        self.assertIn("README.md no longer contains 'Other arguments' after", str(reworded.exception))
        with self.assertRaises(AssertionError) as missing:
            read('docs/NO-SUCH-FILE.md')
        self.assertIn('git checkout -- docs/NO-SUCH-FILE.md', str(missing.exception))
        with self.assertRaises(AssertionError) as empty:
            tool_names('pub fn tool_registry() {}\n///')
        self.assertIn('tool_names() in scripts/check-docs.py', str(empty.exception))

    def test_failures_hide_tracebacks_unless_debug(self):
        class Drift(unittest.TestCase):
            def test_drift(self):
                section('', '## Gone', '', 'README.md')

        for debug in (False, True):
            with self.subTest(debug=debug):
                out = io.StringIO()
                passed = run(['check-docs.py', '--debug'] if debug else ['check-docs.py'], Drift, out)
                self.assertFalse(passed)
                self.assertIn("README.md no longer contains '## Gone'", out.getvalue())
                self.assertEqual('Traceback (most recent call last)' in out.getvalue(), debug)
                self.assertEqual('Run it again with --debug' in out.getvalue(), not debug)


def run(argv, case=DocumentationContracts, stream=None):
    """Run the checks. Returns True when all pass. `--debug` keeps tracebacks."""
    debug = '--debug' in argv
    stream = stream or sys.stderr
    # unittest leaves out of a traceback every frame from a module that sets this.
    # The key's presence is what counts, so a nested run restores the outer state.
    outer = '__unittest' in globals()
    globals().pop('__unittest', None)
    if not debug:
        globals()['__unittest'] = True
    try:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(case)
        result = unittest.TextTestRunner(stream=stream).run(suite)
    finally:
        globals().pop('__unittest', None)
        if outer:
            globals()['__unittest'] = True
    if not result.wasSuccessful() and not debug:
        stream.write('Each failure above names the file to edit. '
                     'Run it again with --debug for tracebacks: python3 scripts/check-docs.py --debug\n')
    return result.wasSuccessful()


if __name__ == '__main__':
    sys.exit(0 if run(sys.argv) else 1)
