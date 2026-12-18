# Installing Ashlr MD

Ashlr MD is available for macOS (Apple Silicon and Intel), Windows (x64) and Linux (x86_64)
from [GitHub Releases](https://github.com/ashlrai/ashlr-md/releases/latest).
Homebrew, winget and AUR packages are unpublished. The definitions live in
[`packaging/`](../packaging/), and [the release guide](RELEASING.md) covers the
manual publishing steps.

---

## macOS

### DMG

1. Go to [github.com/ashlrai/ashlr-md/releases/latest](https://github.com/ashlrai/ashlr-md/releases/latest).
2. Download `Ashlr_MD_X.Y.Z_aarch64.dmg` on Apple Silicon (M1 or later), or
   `Ashlr_MD_X.Y.Z_x64.dmg` on an Intel Mac. Releases before 0.7.3 have no
   Intel build.
3. Open the DMG, drag **Ashlr MD.app** to `/Applications`.
4. On first launch, right-click the app and choose **Open** to bypass Gatekeeper
   (required for unsigned/unnotarized builds; see note below).

> **Note on Gatekeeper:** Current releases are not notarized with an Apple
> Developer ID, so macOS shows a warning. Right-click → Open bypasses this one
> time. Once you have opened it this way, future launches work normally.

The app bundle also carries the `mdopen` CLI and the `mdopener-mcp` MCP server
in `/Applications/Ashlr MD.app/Contents/Resources/`. Neither is on your `PATH`
after install. **Preferences → Command-line tool → Install mdopen** symlinks
`mdopen` into `/usr/local/bin`, or into `~/.local/bin` when that is not
writable. To connect Claude Code, Codex or Cursor to `mdopener-mcp`, see the
[AI agent guide](AGENTS.md).

### Set Ashlr MD as the default Markdown app (macOS)

1. Right-click any `.md` file in Finder → **Get Info**.
2. Under **Open with**, select **Ashlr MD**.
3. Click **Change All…** to apply to all `.md` files.

---

## Windows

### Option A: NSIS Installer (recommended)

1. Go to [github.com/ashlrai/ashlr-md/releases/latest](https://github.com/ashlrai/ashlr-md/releases/latest).
2. Download `Ashlr_MD_X.Y.Z_x64-setup.exe`.
3. Run the installer. It installs for the current user to `%LOCALAPPDATA%\Ashlr MD\`
   by default.
4. If Windows Defender SmartScreen appears, click **More info → Run anyway**.
   (This warning appears for unsigned installers. It will disappear once the
   app is code-signed with an EV/OV certificate.)

**Silent install** (for IT/automation). One command from PowerShell downloads the latest release and installs it:

```powershell
irm https://raw.githubusercontent.com/ashlrai/ashlr-md/main/scripts/install.ps1 | iex
```

<!-- fresh:begin install-snippet -->
Download the desired release from [Releases](https://github.com/ashlrai/ashlr-md/releases/latest), replace `X.Y.Z` with that download's version, then run the Windows silent installer:

```bat
Ashlr_MD_X.Y.Z_x64-setup.exe /S
```
<!-- fresh:end -->

The installer puts the `mdopen` CLI (`mdopen.exe`) and the `mdopener-mcp` MCP
server (`mdopener-mcp.exe`) next to the app in `%LOCALAPPDATA%\Ashlr MD\`.
Neither is on your `PATH` after install. Use **Preferences → Command-line tool
→ Install mdopen**, which copies `mdopen.exe` to `%USERPROFILE%\.local\bin\`
(add that folder to your user `PATH`), or call it by its full path:
`& "$env:LOCALAPPDATA\Ashlr MD\mdopen.exe" notes.md` in PowerShell.

### Option B: MSI Package

Download `Ashlr_MD_X.Y.Z_x64_en-US.msi` from the same release page.
Double-click to install, or deploy silently via Group Policy / MDM.

### Set Ashlr MD as the default Markdown app (Windows)

The NSIS installer registers `.md`, `.markdown`, `.mdown`, `.mkd`, and `.mdx`
file associations automatically. To change the default:

1. Right-click a `.md` file → **Open with → Choose another app**.
2. Select **Ashlr MD** → tick **Always use this app** → OK.

---

## Linux

Release file names carry the version, for example `Ashlr_MD_X.Y.Z_amd64.deb`.
Set `VERSION` to the number of the
[latest release](https://github.com/ashlrai/ashlr-md/releases/latest), without
the leading `v` of its tag, before running the commands below.

### Option A: Debian / Ubuntu (.deb)

```bash
VERSION=X.Y.Z  # the latest release, for example 1.2.3

# Download the .deb
curl -fL -o AshlrMD.deb \
  "https://github.com/ashlrai/ashlr-md/releases/download/v${VERSION}/Ashlr_MD_${VERSION}_amd64.deb"

# Install it; apt also pulls in its dependencies
sudo apt-get install ./AshlrMD.deb
```

The `.deb` installs:
- App binary at `/usr/bin/md-opener`
- `.desktop` entry at `/usr/share/applications/Ashlr MD.desktop`
- The `mdopen` CLI and the `mdopener-mcp` MCP server in `/usr/lib/Ashlr MD/`
- Icons under `/usr/share/icons/hicolor/`

`mdopen` is not on your `PATH` after install. Use **Preferences → Command-line
tool → Install mdopen**, which symlinks it into `/usr/local/bin`, or into
`~/.local/bin` when that is not writable. Or call it by its full path:
`"/usr/lib/Ashlr MD/mdopen" notes.md`.

After install, `.md` files will appear in **Open With → Ashlr MD** in Nautilus
and other XDG-compliant file managers.

### Fedora / RHEL (.rpm)

Download `Ashlr_MD_X.Y.Z_x86_64.rpm`, saved here as `AshlrMD.rpm`:

```bash
VERSION=X.Y.Z  # the latest release, for example 1.2.3

# Download the .rpm
curl -fL -o AshlrMD.rpm \
  "https://github.com/ashlrai/ashlr-md/releases/download/v${VERSION}/Ashlr_MD_${VERSION}_x86_64.rpm"

# Install it; dnf also pulls in its dependencies
sudo dnf install ./AshlrMD.rpm
```

### Option B: AppImage (portable, any distro)

Download `Ashlr_MD_X.Y.Z_amd64.AppImage`, saved here as `AshlrMD.AppImage`, the
name the rest of this guide and [docs/AGENTS.md](./AGENTS.md) use:

```bash
VERSION=X.Y.Z  # the latest release, for example 1.2.3

# Download the AppImage
curl -fL -o AshlrMD.AppImage \
  "https://github.com/ashlrai/ashlr-md/releases/download/v${VERSION}/Ashlr_MD_${VERSION}_amd64.AppImage"

# Make executable and run
chmod +x AshlrMD.AppImage
./AshlrMD.AppImage
```

The first time it runs, the AppImage registers the `mdopener://` scheme for
your user (a hidden `md-opener-handler.desktop` entry under
`~/.local/share/applications/` that points at the AppImage), so `mdopen` and
agent deep links reach it. If you move the AppImage, run it once from its new
place to update that entry. It does not add a launcher, icons or an **Open
With** entry for `.md` files; for that, use a desktop integration tool such
as [appimaged](https://github.com/probonopd/go-appimage) or AppImageLauncher.

> The AppImage bundles all dependencies and runs on any x86_64 Linux distro
> with glibc ≥ 2.35 (Ubuntu 22.04+, Fedora 36+, etc.).

### Set Ashlr MD as the default Markdown app (Linux)

With the `.deb` or `.rpm` installed, use **Preferences → Default Markdown app →
Make Default**, or run `xdg-mime` yourself. The desktop entry is named after
the product, with a space, so quote it:

```bash
# Register the MIME type association
xdg-mime default "Ashlr MD.desktop" text/markdown
xdg-mime default "Ashlr MD.desktop" text/x-markdown

# Verify
xdg-mime query default text/markdown
# → Ashlr MD.desktop
```

### Linux troubleshooting

Checked against the v0.4.0 `.deb` and AppImage on Debian 13 (x86_64).

**`dpkg -i` stops with unmet dependencies.** The `.deb` depends on
`libwebkit2gtk-4.1-0` and `libgtk-3-0`, which `dpkg` does not fetch. Let apt
pull them in and finish the install:

```bash
sudo apt-get install -f
```

Installing with `sudo apt-get install ./AshlrMD.deb`, as in Option A, avoids
this.

**Connecting an agent when you use the AppImage.** `mdopener-mcp` lives inside
the AppImage, which is mounted at a different temporary path on every run, so
there is no `/usr/lib/Ashlr MD/mdopener-mcp` to point Claude Code, Codex or
Cursor at. Either install the `.deb` or `.rpm`, or extract the AppImage once and
use the extracted copy:

```bash
./AshlrMD.AppImage --appimage-extract
# Verify the extracted MCP server:
"$PWD/squashfs-root/usr/lib/Ashlr MD/mdopener-mcp" --version
```

Use that executable's absolute path when [registering your client](./AGENTS.md#claude-code).
Extract again after you update the AppImage, so the agent runs the new version.

**`Cannot mount AppImage, please check your FUSE setup.`** The AppImage uses
the static type 2 runtime, so it does not need `libfuse2` (it ran on Debian 13
with only libfuse3 installed). Where FUSE is not available at all, for example
in a container without `/dev/fuse`, run it without mounting:

```bash
./AshlrMD.AppImage --appimage-extract-and-run
```

**`mdopen: command not found`.** Neither package puts `mdopen` on your `PATH`;
see the note under Option A above.

---

## Auto-Updates

Ashlr MD checks for updates a few seconds after each launch (all platforms)
using the Tauri updater. When a new version is available, it asks whether to
install it. Click **Install** to download and install; the app relaunches into
the new version. **Later** dismisses the prompt until the next launch.

There is no menu command to check by hand: quit and reopen the app to check
again. A failed check (offline, for example) is silent.
If downloading or installing an accepted update fails, a toast reports the
failure and suggests trying again later or installing from the releases page.

---

## Uninstalling

| Platform | Method |
|---|---|
| macOS DMG | Drag `Ashlr MD.app` from `/Applications` to Trash |
| Windows | Settings → Apps → Ashlr MD → Uninstall |
| Linux .deb | `sudo apt remove ashlr-md` |
| Linux .rpm | `sudo dnf remove ashlr-md` |
| Linux AppImage | Delete the `.AppImage` file, and `~/.local/share/applications/md-opener-handler.desktop` (the `mdopener://` handler it registered) |

Preferences and app data are stored at:
- **macOS:** `~/Library/Application Support/app.mdopener.desktop`
- **Windows:** `%APPDATA%\app.mdopener.desktop`
- **Linux:** `~/.config/app.mdopener.desktop`

On every platform the app and its agent tools also keep `~/.mdopener/`
(`%USERPROFILE%\.mdopener\` on Windows): the IPC port and token files,
`sessions/` (the conversation memory agents save) and `reviews/` (saved
reviews). The `mdopen` link or copy made with **Install mdopen** stays too:
`/usr/local/bin/mdopen` or `~/.local/bin/mdopen` on macOS and Linux,
`%USERPROFILE%\.local\bin\mdopen.exe` on Windows.

These are not removed by a standard uninstall; delete them manually if you
want a clean slate.
