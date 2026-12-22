#!/usr/bin/env bash
# =============================================================================
# Ashlr MD — build-from-source installer
#
# Clones (or uses an existing checkout), builds the app (macOS only; other
# systems get the CLI and MCP server) and its CLI tools,
# installs them to standard locations, and registers the MCP server with
# Claude Code if the CLI is present.
#
# Usage:
#   # Fresh install (curl-able):
#   bash <(curl -fsSL https://raw.githubusercontent.com/ashlrai/ashlr-md/main/scripts/install.sh)
#
#   # Or run directly from a checkout:
#   bash scripts/install.sh
#
#   # Skip the app build (CLI + MCP only, useful for CI agents):
#   SKIP_APP_BUILD=1 bash scripts/install.sh
#
# Links mdopen and mdopener-mcp into /usr/local/bin, or ~/.local/bin when
# that directory is not writable.
#
# Requirements: Rust (rustup), Bun, git. Full macOS app: Xcode 26 / Swift 6.2+
# with macOS 26 SDK for the declared Swift sidecars; CLI/MCP-only skips Swift.
# =============================================================================

set -euo pipefail

# ── Colours ───────────────────────────────────────────────────────────────────
BOLD=$'\033[1m'
GREEN=$'\033[0;32m'
YELLOW=$'\033[0;33m'
RED=$'\033[0;31m'
RESET=$'\033[0m'

info()    { echo "${BOLD}[ashlr-md]${RESET} $*"; }
success() { echo "${GREEN}${BOLD}[ashlr-md]${RESET}${GREEN} $*${RESET}"; }
warn()    { echo "${YELLOW}${BOLD}[ashlr-md]${RESET}${YELLOW} $* ${RESET}" >&2; }
die()     { echo "${RED}${BOLD}[ashlr-md] ERROR:${RESET}${RED} $*${RESET}" >&2; exit 1; }

# ── Configuration (override via environment) ──────────────────────────────────
REPO_URL="${REPO_URL:-https://github.com/ashlrai/ashlr-md.git}"
INSTALL_DIR="${INSTALL_DIR:-/Applications}"
CLI_BIN_DIR="${CLI_BIN_DIR:-/usr/local/bin}"
SKIP_APP_BUILD="${SKIP_APP_BUILD:-0}"
BUILD_APP=0
if [[ "$SKIP_APP_BUILD" != "1" && "$(uname -s)" == "Darwin" ]]; then
  BUILD_APP=1
fi

# ── 1. Preflight checks ───────────────────────────────────────────────────────
info "Checking prerequisites…"

check_cmd() {
  local cmd="$1" hint="$2"
  if ! command -v "$cmd" &>/dev/null; then
    die "$cmd is not installed. $hint"
  fi
}

# A missing tool names the install command for this OS; git on macOS comes
# with the Xcode Command Line Tools.
pkg_hint() {
  case "$(uname -s)-$1" in
    Darwin-git) echo "Install Xcode Command Line Tools: xcode-select --install" ;;
    Darwin-*) echo "Install it via Homebrew: brew install $1" ;;
    *) echo "Install it: sudo apt install $1 (Debian/Ubuntu), sudo dnf install $1 (Fedora)" ;;
  esac
}

check_cmd git  "$(pkg_hint git)"
check_cmd curl "$(pkg_hint curl)"
if [[ "$BUILD_APP" == "1" ]]; then
  check_cmd bun  "Install Bun: https://bun.sh (curl -fsSL https://bun.sh/install | bash)"
fi

# macOS probe: Apple Silicon vs Intel, and Xcode Command Line Tools.
probe_macos() {
  local machine clt
  machine="$(uname -m)"
  case "$machine" in
    arm64) info "Mac CPU: Apple Silicon (arm64)." ;;
    x86_64) info "Mac CPU: Intel (x86_64)." ;;
    *) die "Unrecognized Mac CPU: ${machine}. Ashlr MD ships only Apple Silicon (arm64) and Intel (x86_64) builds. Open a native Terminal (where uname -m prints arm64 or x86_64) and run: bash scripts/install.sh" ;;
  esac
  if ! clt="$(xcode-select -p 2>/dev/null)"; then
    die "Xcode Command Line Tools are not installed. Run: xcode-select --install"
  fi
  info "Xcode Command Line Tools: ${clt}"
}

# macOS-only check: Tauri 2 requires macOS 10.15+
if [[ "$(uname)" == "Darwin" ]]; then
  SW_VER=$(sw_vers -productVersion 2>/dev/null || echo "0.0")
  IFS='.' read -ra VER_PARTS <<< "$SW_VER"
  MAJOR="${VER_PARTS[0]:-0}" MINOR="${VER_PARTS[1]:-0}"
  if (( MAJOR < 10 || (MAJOR == 10 && MINOR < 15) )); then
    die "Ashlr MD needs macOS 10.15 Catalina or later (you have $SW_VER). Update macOS from Apple menu > System Preferences > Software Update, then run: bash scripts/install.sh"
  fi
  info "macOS $SW_VER — OK"
  probe_macos
fi

# ── 2. Resolve repo directory ─────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Detect whether we're already inside a checkout.
if [[ -f "$REPO_ROOT/src-tauri/Cargo.toml" ]]; then
  info "Using existing checkout at $REPO_ROOT"
else
  # Not inside a checkout — clone into ~/ashlr-md (or a custom path).
  CLONE_DIR="${CLONE_DIR:-$HOME/ashlr-md}"
  if [[ -d "$CLONE_DIR/.git" ]]; then
    info "Updating existing clone at $CLONE_DIR…"
    git -C "$CLONE_DIR" pull --ff-only
  else
    info "Cloning $REPO_URL → $CLONE_DIR…"
    git clone "$REPO_URL" "$CLONE_DIR"
  fi
  REPO_ROOT="$CLONE_DIR"
fi

cd "$REPO_ROOT"

# Source from the checkout after resolving it, including for the bootstrap URL.
# shellcheck source=scripts/rustc-version.sh
source "$REPO_ROOT/scripts/rustc-version.sh"
require_rustc "$REPO_ROOT"

# ── 3. Install JS/TS dependencies ─────────────────────────────────────────────
if [[ "$BUILD_APP" == "1" ]]; then
  info "Installing JS dependencies (bun install)…"
  bun install --frozen-lockfile --ignore-scripts
else
  info "Skipping JS dependencies (CLI and MCP only)."
fi

# ── 4. Build the sidecar binaries ─────────────────────────────────────────────
if [[ "$(uname -s)" == "Darwin" && "$SKIP_APP_BUILD" != "1" ]]; then
  info "Building the Rust and Swift sidecars required by the macOS app…"
  bash scripts/build-sidecars.sh

  # The shared helper is best-effort for Swift; the full macOS app's overlay
  # still declares both resources. Refuse before packaging if one did not
  # build, without creating stubs or silently changing release resources.
  [[ -f "src-tauri/target/release/mdopener-afm" ]] || \
    die "The macOS app requires mdopener-afm. Install Xcode 26 / Swift 6.2+ with the macOS 26 SDK, then run: bash src-tauri/bins/mdopener-afm/build.sh. Retry this installer, or use SKIP_APP_BUILD=1 for Rust CLI/MCP only."
  [[ -f "src-tauri/target/release/mdopener-setdefault" ]] || \
    die "The macOS app requires mdopener-setdefault. Install a compatible Xcode/macOS SDK (see src-tauri/bins/mdopener-setdefault/build.sh), then run: bash src-tauri/bins/mdopener-setdefault/build.sh. Retry this installer, or use SKIP_APP_BUILD=1 for Rust CLI/MCP only."
else
  info "Building sidecar binaries (mdopen + mdopener-mcp)…"
  cargo build --release \
    --manifest-path src-tauri/Cargo.toml \
    -p mdopen \
    -p mdopener-mcp
fi

MCP_BIN="$REPO_ROOT/src-tauri/target/release/mdopener-mcp"
MDOPEN_BIN="$REPO_ROOT/src-tauri/target/release/mdopen"
# cargo on Windows writes mdopen.exe. The Unix name is unchanged.
if [[ ! -f "$MCP_BIN" && -f "${MCP_BIN}.exe" ]]; then MCP_BIN="${MCP_BIN}.exe"; fi
if [[ ! -f "$MDOPEN_BIN" && -f "${MDOPEN_BIN}.exe" ]]; then MDOPEN_BIN="${MDOPEN_BIN}.exe"; fi

[[ -f "$MCP_BIN" ]]    || die "mdopener-mcp binary not found at $MCP_BIN. Rebuild: cargo build --release --manifest-path src-tauri/Cargo.toml -p mdopen -p mdopener-mcp"
[[ -f "$MDOPEN_BIN" ]] || die "mdopen binary not found at $MDOPEN_BIN. Rebuild: cargo build --release --manifest-path src-tauri/Cargo.toml -p mdopen -p mdopener-mcp"
success "Sidecar binaries built."

# ── 5. Build + install the .app (unless skipped) ─────────────────────────────
APP_BINARY="$MCP_BIN"   # default: use the target/release binary for MCP reg

if [[ "$SKIP_APP_BUILD" == "1" ]]; then
  warn "SKIP_APP_BUILD=1 — skipping Tauri build and .app installation."
elif [[ "$(uname -s)" != "Darwin" ]]; then
  # Only the macOS .app is built and installed here; elsewhere the build ran
  # for minutes and then failed looking for bundle/macos.
  warn "Building and installing the app is macOS-only; installing the CLI and MCP server only."
  warn "Get the app for this OS from https://github.com/ashlrai/ashlr-md/releases/latest"
else
  info "Building Ashlr MD.app (bun run tauri build)…"
  info "This takes 2–5 minutes on first run."
  bun run tauri build

  # Locate the freshly built .app bundle.
  APP_PATH="$(find "$REPO_ROOT/src-tauri/target/release/bundle/macos" \
    -name "Ashlr MD.app" -maxdepth 2 | head -1)"
  [[ -n "$APP_PATH" ]] || die "Ashlr MD.app was not produced under $REPO_ROOT/src-tauri/target/release/bundle/macos. Read the tauri build output above for the failed step, fix it, and re-run: bun run tauri build"
  success "Built: $APP_PATH"

  # Copy to /Applications (requires write permission; prompt sudo if needed).
  DEST_APP="$INSTALL_DIR/Ashlr MD.app"
  if [[ -w "$INSTALL_DIR" ]]; then
    info "Copying to $DEST_APP…"
    rm -rf "$DEST_APP"
    cp -R "$APP_PATH" "$DEST_APP"
  else
    info "Copying to $DEST_APP (requires sudo)…"
    sudo rm -rf "$DEST_APP"
    sudo cp -R "$APP_PATH" "$DEST_APP"
  fi
  success "Ashlr MD installed to $DEST_APP"
  APP_BINARY="$DEST_APP/Contents/Resources/mdopener-mcp"
fi

# ── 6. Symlink mdopen and mdopener-mcp ────────────────────────────────────────
info "Symlinking mdopen and mdopener-mcp…"
# An existing directory the user cannot write (a root-owned /usr/local/bin)
# passes `mkdir -p`, so writability is checked after it, and a failed link
# falls through to the next directory instead of being reported as done.
install_cli_to() {
  local dir="$1"
  mkdir -p "$dir" 2>/dev/null || return 1
  [[ -w "$dir" ]] || return 1
  local open_leaf mcp_leaf
  open_leaf="$(basename "$MDOPEN_BIN")"
  mcp_leaf="$(basename "$MCP_BIN")"
  ln -sf "$MDOPEN_BIN" "$dir/$open_leaf" || return 1
  ln -sf "$MCP_BIN" "$dir/$mcp_leaf" || return 1
  # Git bash runs `mdopen` when the file on disk is mdopen.exe.
  if [[ "$open_leaf" == *.exe ]]; then ln -sf "$MDOPEN_BIN" "$dir/${open_leaf%.exe}" || return 1; fi
  if [[ "$mcp_leaf" == *.exe ]]; then ln -sf "$MCP_BIN" "$dir/${mcp_leaf%.exe}" || return 1; fi
  success "mdopen → $dir/$open_leaf"
  success "mdopener-mcp → $dir/$mcp_leaf"
}

# Whether the directory $1 is on PATH, as the shell will look it up.
on_path() {
  case ":$PATH:" in *":$1:"* | *":$1/:"*) return 0 ;; esac
  return 1
}

# A linked directory that is not on PATH leaves `mdopen` "command not found":
# say how to add it, for the login shell macOS (zsh) or Linux (bash) starts
# with, as the app's Install mdopen does. A directory already on PATH says
# nothing more.
# The rc file is printed for the user to paste, so its `~` stays literal.
# shellcheck disable=SC2088
path_hint() {
  local dir="$1" rc="~/.bashrc"
  on_path "$dir" && return 0
  [[ "$(uname -s)" == "Darwin" ]] && rc="~/.zshrc"
  warn "$dir is not on your PATH yet. Add it, then open a new terminal:"
  warn "  echo 'export PATH=\"$dir:\$PATH\"' >> $rc"
}

if install_cli_to "$CLI_BIN_DIR"; then
  path_hint "$CLI_BIN_DIR"
else
  FALLBACK="$HOME/.local/bin"
  warn "$CLI_BIN_DIR is not writable — trying $FALLBACK"
  if install_cli_to "$FALLBACK"; then
    path_hint "$FALLBACK"
  else
    warn "Could not install mdopen or mdopener-mcp. Run manually:"
    warn "  sudo ln -sf \"$MDOPEN_BIN\" /usr/local/bin/mdopen"
    warn "  sudo ln -sf \"$MCP_BIN\" /usr/local/bin/mdopener-mcp"
  fi
fi

# ── 7. Register MCP server with Claude Code ───────────────────────────────────
# Register $APP_BINARY as Claude Code's ashlr-md server. A second run (an
# update) used to stop here: `claude mcp add` refuses a name that is already
# registered, and the advice was to run that same command. As the app's
# Connect button does (connect_agent_cli in src-tauri/src/agent_setup.rs), a
# registration of this binary is kept, one whose program no longer exists is
# replaced, and one that runs another program that exists is left alone.
register_claude() {
  local out status current
  local add=(claude mcp add --scope user ashlr-md "$APP_BINARY")
  local remove=(claude mcp remove --scope user ashlr-md)
  if out="$("${add[@]}" 2>&1)"; then
    [[ -z "$out" ]] || printf '%s\n' "$out"
    success "MCP server registered. Restart Claude Code to activate it."
    return 0
  else
    status=$?
  fi
  if [[ "$out" != *already* ]]; then
    [[ -z "$out" ]] || printf '%s\n' "$out" >&2
    warn "Registration failed (exit $status). Run manually:"
    warn "  claude mcp add --scope user ashlr-md \"$APP_BINARY\""
    return 0
  fi
  current="$(claude mcp get ashlr-md 2>/dev/null |
    sed -n 's/^[[:space:]]*Command:[[:space:]]*//p' | head -n 1)" || current=""
  if [[ -n "$current" && ( "$current" == "$APP_BINARY" || "$current" -ef "$APP_BINARY" ) ]]; then
    success "MCP server already registered, running $APP_BINARY."
  elif [[ -n "$current" && ! -e "$current" ]]; then
    if "${remove[@]}" >/dev/null 2>&1 && "${add[@]}" >/dev/null 2>&1; then
      success "MCP server re-registered: it ran $current, which no longer exists, and now runs $APP_BINARY. Restart Claude Code to activate it."
    else
      warn "ashlr-md is registered with $current, which no longer exists, and replacing it failed. Run manually:"
      warn "  claude mcp remove --scope user ashlr-md && claude mcp add --scope user ashlr-md \"$APP_BINARY\""
    fi
  elif [[ -n "$current" ]]; then
    warn "ashlr-md is already registered with Claude Code, running $current. It was left as it is. To use $APP_BINARY instead, run:"
    warn "  claude mcp remove --scope user ashlr-md && claude mcp add --scope user ashlr-md \"$APP_BINARY\""
  else
    warn "ashlr-md is already registered with Claude Code, which did not say what it runs. If it is not $APP_BINARY, run:"
    warn "  claude mcp remove --scope user ashlr-md && claude mcp add --scope user ashlr-md \"$APP_BINARY\""
  fi
}

if command -v claude &>/dev/null; then
  info "Registering Ashlr MD MCP server with Claude Code…"
  register_claude
else
  info "Claude Code CLI not found — skipping MCP registration."
  info "Once you install Claude Code, run:"
  info "  claude mcp add --scope user ashlr-md \"$APP_BINARY\""
fi

# ── 8. Next steps ─────────────────────────────────────────────────────────────
echo ""
success "Installation complete."
echo ""
echo "${BOLD}Next steps:${RESET}"
echo "  1. Open a file:   mdopen \"$REPO_ROOT/README.md\""
echo "  2. JSON check:    mdopener-mcp doctor --json"
echo "  3. Tool schemas:  mdopener-mcp --export-tool-schema"
if command -v claude &>/dev/null; then
  echo "  4. Restart Claude Code so it loads the ashlr-md server."
else
  echo "  4. Install Claude Code, then run: claude mcp add --scope user ashlr-md \"$APP_BINARY\""
fi
echo ""
if [ -f "$REPO_ROOT/scripts/phantom-check.sh" ]; then
  bash "$REPO_ROOT/scripts/phantom-check.sh" | sed 's/^/  /'
  echo ""
fi
echo "  Docs: https://github.com/ashlrai/ashlr-md/blob/main/llms.txt"
echo ""
