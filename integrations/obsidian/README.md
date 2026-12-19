# Open in Ashlr MD: Obsidian Plugin

Send any note from your [Obsidian](https://obsidian.md) vault to
**[Ashlr MD](https://md.ashlr.ai)**, a beautiful, AI-native Markdown app for
macOS, Windows and Linux, with a single click or keyboard shortcut.

> **Desktop-only.** Requires Ashlr MD installed so the `mdopener://` URL scheme
> is registered on your computer.

---

## What it does

| Entry point | Action |
|---|---|
| **Ribbon icon** (left sidebar) | Open the active note in Ashlr MD |
| **Command palette** → "Open current note in Ashlr MD" | Open with your default mode setting |
| **Command palette** → "Open current note in Ashlr MD (edit mode)" | Always open in WYSIWYG edit mode |
| **Right-click a file** in the file explorer | "Open in Ashlr MD" |
| **Right-click** inside the editor | "Open in Ashlr MD" |
| **Settings → Open in Ashlr MD** | Toggle "open in edit mode by default" |

Ashlr MD opens only Markdown notes (`.md`, `.markdown`, `.mdown`, `.mkd`,
`.mdx`) that are not dotfiles, so the menu items and commands are offered only
for those; the ribbon icon says so for any other active file.

The plugin resolves the vault-relative path to an absolute file-system path and
fires `mdopener://open?path=<encoded-absolute-path>[&mode=edit]`.  Ashlr MD
picks it up instantly via its registered URL scheme.

---

## Requirements

- **Obsidian desktop** on macOS, Windows or Linux (the plugin sets
  `isDesktopOnly: true`, so it does not load on mobile)
- **Ashlr MD** installed: [download here](https://github.com/ashlrai/ashlr-md/releases/latest)
- Obsidian **1.4.0** or later

---

## Build

Needs [Bun](https://bun.sh) and Node.js 22.15 or later (the tests run under
Node with `--experimental-strip-types` and `module.registerHooks`).

```bash
cd integrations/obsidian
bun install --frozen-lockfile
bun run build      # produces main.js (minified, CJS)
# or for watch/dev mode:
bun run dev
bun run test       # links.ts and the plugin in main.ts, under node:test
bun run typecheck  # tsc --noEmit
```

`--frozen-lockfile` installs the versions `bun.lock` pins, including the
`obsidian` API package, which `package.json` lists as `latest`. `npm install`
ignores `bun.lock` and would resolve whatever is newest. Use `bun run test`,
not `bun test`: the script runs the tests under Node, and `bun test` would
use Bun's own runner instead.

---

## Install manually

1. Build (see above) so `main.js` exists. GitHub releases ship the desktop
   app only, not a prebuilt plugin, so build it from source.
2. Create the plugin folder inside your vault:
   ```
   <your-vault>/.obsidian/plugins/ashlr-md/
   ```
3. Copy these three files into that folder:
   ```
   manifest.json
   main.js
   styles.css
   ```
4. In Obsidian: **Settings → Community plugins → Installed plugins** → toggle
   **"Open in Ashlr MD"** on.
5. (Optional) assign a hotkey under **Settings → Hotkeys**; search for
   "Ashlr MD".

---

## Caveats

- **Local vaults only.** The plugin requires a `FileSystemAdapter` to resolve
  the absolute path.  Vaults backed by a remote adapter (e.g. a hypothetical
  cloud-only vault) will see a friendly notice instead of opening.
- **Ashlr MD must be installed.** If the URL scheme is not registered, the
  plugin shows a "could not launch the app" notice where the operating
  system reports that no app handles the link (some Linux desktops report
  nothing, and then nothing opens). Install Ashlr MD from
  [GitHub Releases](https://github.com/ashlrai/ashlr-md/releases/latest).
- **Where `mdopener://` is registered.** The macOS app registers it on
  install; the Windows installers (`.msi`, `-setup.exe`) and the Linux
  `.deb`/`.rpm` packages register it too (through their desktop file on
  Linux). An AppImage has no installer, so it registers the scheme for your
  user the first time you run it: run the AppImage once before using the
  plugin.

---

## Development

The plugin is plain TypeScript bundled with esbuild, the standard Obsidian
plugin toolchain.  Source entry point: `main.ts`.

```
integrations/obsidian/
├── main.ts           ← plugin source
├── main.test.ts      ← node:test suite for main.ts, with a stand-in for `obsidian`
├── links.ts          ← pure helpers and strings (tested by links.test.ts)
├── links.test.ts     ← node:test suite for links.ts
├── styles.css        ← minimal CSS (Obsidian design tokens)
├── manifest.json     ← plugin metadata
├── versions.json     ← minAppVersion map
├── package.json      ← build deps + scripts
├── bun.lock          ← pinned dependency versions
├── tsconfig.json     ← TypeScript config
├── esbuild.config.mjs← bundler config
└── .gitignore
```

---

## Part of Ashlr

Ashlr MD is the Markdown workbench in the
[AshlrAI open-source ecosystem](https://github.com/ashlrai#the-open-source-ecosystem). An agent can open, edit and export
Markdown over MCP, then hand it to a person for review. This plugin sends an Obsidian note there.
See [Part of Ashlr](https://github.com/ashlrai/ashlr-md/blob/main/README.md#part-of-ashlr).

Agents maintain this plugin with the rest of the repository. Phantom
(`phm improve`) and other coding agents open pull requests and merge them once
the required checks pass, under the rules in [AGENTS.md](https://github.com/ashlrai/ashlr-md/blob/main/AGENTS.md) and
the checks in [CONTRIBUTING.md](https://github.com/ashlrai/ashlr-md/blob/main/CONTRIBUTING.md#quality-gates-all-must-pass).
People contribute the same way: see
[Contribute with an agent](https://github.com/ashlrai/ashlr-md/blob/main/CONTRIBUTING.md#contribute-with-an-agent).

---

## License

MIT. Part of the [Ashlr MD](https://github.com/ashlrai/ashlr-md) project.
