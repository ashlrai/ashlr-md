# Releasing Ashlr MD

Complete runbook for cutting a release, managing artifacts, and updating
downstream distribution channels (Homebrew, winget, AUR).

---

## Automatic releases

Merge a version bump (every version carrier in section 1 must agree) and
`.github/workflows/auto-tag.yml` does the rest: once every required check on
that exact `main` commit is green it creates `vX.Y.Z` with the ashlr-release
GitHub App token, which starts `release.yml`. If no release run appears within
about two minutes, it dispatches `release.yml` once. No manual step is needed.

Manual paths, one command each:

```bash
gh workflow run auto-tag.yml -R ashlrai/ashlr-md              # tag current main if absent and green
gh workflow run release.yml -R ashlrai/ashlr-md -f version=X.Y.Z   # build existing tag vX.Y.Z
```

`release.yml` stays build-only. Assembly stays read-only. After that
assembly succeeds, `release-publish.yml` publishes the GitHub Release from the
verified staging (section 4). The full-suite gate accepts a
successful `ci.yml` run on the exact tag commit from either `workflow_dispatch`
or the post-merge push to `main`.
It waits up to 15 minutes for that exact-SHA CI to finish, since the tag can
arrive before the full suites complete. API errors or malformed evidence stop
the gate immediately. Assembly independently verifies the full CI evidence in section 4.

Current CI records separate `Linux full suite (JS)` and `Linux full suite (Rust)`
jobs, plus `macOS full suite`. The Linux JS job runs the unit project and builds
the frontend. The Linux Rust job runs the assembly validator, workspace Clippy
and tests, and the CLI Vitest project. The macOS job runs workspace Clippy with
all targets. Release provenance requires the current job names and their
configured successful steps. Historical native QA can also recognize the old
combined `Linux full suite` job and the old typecheck job name for earlier releases.

---

## 1. Pre-release Checklist

Before tagging, complete every item:

- [ ] All CI checks passing on `main`.
- [ ] Update `version` in **`src-tauri/tauri.conf.json`** (e.g. `"0.2.0"`).
- [ ] Update `version` in **`src-tauri/Cargo.toml`** `[package]` section to match.
- [ ] Update `version` in **`package.json`** to match.
- [ ] Update `version` in the sidecar manifests
  **`src-tauri/bins/mdopen/Cargo.toml`** and
  **`src-tauri/bins/mdopener-mcp/Cargo.toml`** to match. `auto-tag.yml` compares
  only the three files above, but `bun run check:version` (part of the
  required check) fails when a sidecar version differs from `package.json`.
- [ ] Update `version` in **`server.json`** to match, as
  [mcp-registry.md](./mcp-registry.md#version-and-validation) asks.
- [ ] Refresh **`src-tauri/Cargo.lock`**: its `md-opener`, `mdopen` and
  `mdopener-mcp` entries pick up the new version the next time Cargo runs,
  for example `cargo check --manifest-path src-tauri/Cargo.toml`.
- [ ] Update **`CHANGELOG.md`**: move the `## [Unreleased]` entries under a new
  heading `## [X.Y.Z] - YYYY-MM-DD` (a hyphen, as in every release heading).
  At the bottom of the file, point `[Unreleased]` at `vX.Y.Z...HEAD` and add
  `[X.Y.Z]: https://github.com/ashlrai/ashlr-md/compare/vPREV...vX.Y.Z`
  above the previous version's line.
- [ ] Run `./scripts/generate-icons.sh` if `src-tauri/icons/icon.svg` changed.
- [ ] Run `bun run check:version` and `bun run fresh:check`. The second
  verifies that `package.json`, `tauri.conf.json` and the new dated
  `CHANGELOG.md` heading agree. Leave `scripts/freshness/published.json`
  alone: it advances only after the release is public (§4, "Advance the
  release receipt").
- [ ] Commit all changes and land them on `main` through a pull request:
  ```bash
  git add src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock \
    src-tauri/bins/mdopen/Cargo.toml src-tauri/bins/mdopener-mcp/Cargo.toml \
    server.json package.json CHANGELOG.md
  git commit -m "chore: release vX.Y.Z"
  ```

---

## 2. Cutting the Tag

Do not push the tag by hand. `auto-tag.yml` is the only place tags are created
(see the comment at the top of that workflow): it creates `vX.Y.Z` with the
ashlr-release GitHub App token once the bump is on `main` and every required
check on that commit is green. If the tag is missing, re-run the gate:

```bash
gh workflow run auto-tag.yml -R ashlrai/ashlr-md
```

The tag triggers `.github/workflows/release.yml`, which fans out across the full
build matrix and **uploads each platform's bundles as workflow artifacts**.

> **`release.yml` does NOT create the GitHub Release.** It is build-only: it
> does not call the Release API or publish `latest.json`. Assembly is also
> read-only. `release-publish.yml` publishes the Release after that assembly
> succeeds (see §4). Until that job publishes, **no release exists and the
> updater sees nothing.**

> Only stable `X.Y.Z` versions are supported end to end. `release.yml` builds
> any `v*` tag, but assembly rejects prerelease versions, and
> `scripts/publish-verified-release.py` always publishes with `prerelease: false`
> and marks the release as Latest.

---

## 3. What the Workflow Produces

The Tauri bundler names each file after `productName` (`Ashlr MD`), space
included, and the workflow uploads them under those names. The release
publishes them under the names in the last column, which the install guide,
the Homebrew cask, the winget manifest and the AUR PKGBUILD download (see §4,
step 4).

| Platform | Runner | Bundler output | Publish as |
|---|---|---|---|
| macOS arm64 | `macos-15` | `Ashlr MD_X.Y.Z_aarch64.dmg` | `Ashlr_MD_X.Y.Z_aarch64.dmg` |
| macOS x86_64 | `macos-15-intel` | `Ashlr MD_X.Y.Z_x64.dmg` | `Ashlr_MD_X.Y.Z_x64.dmg` |
| Linux x86_64 | `ubuntu-22.04` | `Ashlr MD_X.Y.Z_amd64.deb` | `Ashlr_MD_X.Y.Z_amd64.deb` |
| Linux x86_64 | `ubuntu-22.04` | `Ashlr MD-X.Y.Z-1.x86_64.rpm` | `Ashlr_MD_X.Y.Z_x86_64.rpm` |
| Linux x86_64 | `ubuntu-22.04` | `Ashlr MD_X.Y.Z_amd64.AppImage` | `Ashlr_MD_X.Y.Z_amd64.AppImage` |
| Windows x86_64 | `windows-latest` | `Ashlr MD_X.Y.Z_x64-setup.exe` (NSIS) | `Ashlr_MD_X.Y.Z_x64-setup.exe` |
| Windows x86_64 | `windows-latest` | `Ashlr MD_X.Y.Z_x64_en-US.msi` | `Ashlr_MD_X.Y.Z_x64_en-US.msi` |

The updater needs a signed artifact for each target, in addition to installer
bundles: macOS uses the `.app.tar.gz` archive and its `.sig` (not the DMG),
Linux uses the AppImage and its `.sig`, and Windows uses one selected signed
installer and its `.sig`. The two macOS archives must be distinguished by
architecture when staged. The workflow does **not** produce `latest.json`
or manifest fragments: the pinned `tauri-action` is called without a release ID
or tag name. Artifact upload runs even after failure and warns on missing files;
a successful upload does not prove the inventory is complete.

### Sidecar binaries per platform

| Binary | macOS | Linux | Windows |
|---|---|---|---|
| `mdopen` | yes | yes | yes (`.exe`) |
| `mdopener-mcp` | yes | yes | yes (`.exe`) |
| `mdopener-afm` (Swift) | yes | no | no |
| `mdopener-setdefault` (Swift) | yes | no | no |

> **macOS AFM sidecar:** `mdopener-afm` requires Xcode 26 / Swift 6.2+
> (macOS 26 SDK). Both macOS runner images ship Xcode 26, but not as the
> default, so the workflow selects the latest Xcode via
> `maxim-lobanov/setup-xcode@v1` (the "Select latest Xcode" step in
> `.github/workflows/release.yml`). Check each build's selected Xcode and
> sidecar output; the Swift sidecars stay best-effort, and all other bundle
> artifacts are unaffected.

---

The release jobs use GitHub's native `macos-15` (ARM64) and
`macos-15-intel` (x86_64) runners, as listed in the
[official image architecture table](https://github.com/actions/runner-images#available-images).
This replaces [retired `macos-13`](https://github.blog/changelog/2025-09-19-github-actions-macos-13-runner-image-is-closing-down/)
and [`macos-14`, retired November 2, 2026](https://github.blog/changelog/2026-10-01-github-actions-macos-14-runner-image-retirement/).
The prerequisite `ci.yml` macOS full-suite job also uses `macos-15`.

Both [ARM64](https://github.com/actions/runner-images/blob/main/images/macos/macos-15-arm64-Readme.md#xcode)
and [Intel](https://github.com/actions/runner-images/blob/main/images/macos/macos-15-Readme.md#xcode)
images include Xcode 26 and the macOS 26 SDK; the release workflow selects the
latest Xcode before building the host-native Rust and Swift sidecars. A successful
native build is still required; these runner selections do not certify signing or
runtime support.

## 4. Assembling & Publishing the GitHub Release

### Isolated read-only Linux assembly

When the local maintainer host is not Linux, use `release-assemble.yml` on
canonical `main`. This workflow assembles staging only. It has read access to
source and original build artifacts, no release-write permission, no OIDC and
no signing key. It never creates tags or publishes a GitHub Release.

`release-assemble-dispatch.yml` runs this dispatch automatically, as
`github-actions[bot]`, when the Release build for an exact `vX.Y.Z` tag
completes successfully on attempt 1 and the tagged commit has successful full
CI. That build may be a tag push, or a `workflow_dispatch` of `release.yml` on
`main` for an already existing tag (`-f version=X.Y.Z`). A dispatch run's head
SHA is the workflow revision on main, not the tag; `source_sha` is still the
peeled tag commit. A dispatch is bound to the prepare job's `release-binding`
artifact (`inputs.version`, tag and sha), not to the job log. Assembly refuses
a tag that already has a published GitHub Release, and a version that is not
strictly greater than the latest published release. Dispatch by hand only to retry.

After the exact tagged source has successful full CI from a manual dispatch or
a canonical push to `main`, and its original
release build (tag push, or main-only `workflow_dispatch` for that tag) has
completed successfully on attempt 1, dispatch:

```sh
gh workflow run release-assemble.yml --repo ashlrai/ashlr-md --ref main \
  -f release_tag=vX.Y.Z -f source_sha=REVIEWED_FULL_SHA \
  -f release_run_id=ORIGINAL_BUILD_RUN_ID -f release_run_attempt=1 \
  -f publication_date=YYYY-MM-DDTHH:MM:SSZ
```

For dependency diagnosis, the same main-only workflow accepts `apt_plan_only=true`.
This separate read-only job skips assembly and compares the fixed ten Linux CI
prerequisites with and without recommended packages. It updates metadata and runs
two simulations; it never installs packages or creates release staging. Keep the
existing required assembly tuple in the dispatch for context; it is unused in
probe mode. The output reports package counts and archive-byte estimates from
exact local APT metadata, not network transfer, cache hits or an install-duration
prediction. The diagnostic also compares four bounded HTTPS GETs: the exact
WebKit and JavaScriptCore archives from the official Azure and Ubuntu archive
mirrors. Package/version/architecture, byte size, filename and SHA-256 come from
the local APT metadata and must match each downloaded body. Payloads stay in
bounded memory and are never executed or installed; failed, partial or changed
responses are not verified measurements. Curl configuration, redirects and
inherited credentials are disabled. Missing or ambiguous evidence stops the
measurement. A lower estimate
alone does not establish that a future full CI pass meets its unchanged deadline.

Record the actual assembly run ID and require success. The uploaded
`ashlr-md-assembly-RUN_ID-ATTEMPT` staging contains four updater payloads,
their original signatures, `latest.json` and `provenance.json`. The latter
binds the exact source, original build run/attempt, artifact IDs/digests,
full CI and selected asset hashes. The workflow downloads original ZIPs
without repacking, preserves the existing strict live provenance checks,
uses the reviewed pinned inspection tools and verifies all signatures and
platform payloads before exposing staging. A failed or skipped check uploads
nothing. Re-running this read-only assembly never re-runs the original build
or publishes anything. `release-publish.yml` publishes only after this
assembly job itself succeeds.

The native installers described below still require separate byte-preserving
staging and independent acceptance. A staging artifact is not publication.
The publish workflow downloads it by its exact artifact name, rechecks its
recorded source/build tuple and every staged hash and signature, then performs
step 6. Keep the resulting public receipt separate from this assembly proof.


Because `release.yml` only uploads artifacts (see §2), assembly has to succeed
and `release-publish.yml` re-checks that evidence before publishing. Do not
publish if required evidence is missing. The local helper is a candidate, not
yet qualified on four actual artifacts from one eligible run. It does not publish.

1. Obtain the original, unmodified ZIP for each of the four workflow artifacts
   from the completed release run. Keep them in one directory, named
   `bundle-macos-15.zip`, `bundle-macos-15-intel.zip`,
   `bundle-ubuntu-22.04.zip` and `bundle-windows-latest.zip`. Do not substitute
   extracted files or ZIPs from another run. The helper queries GitHub's public
   API itself, binds the reviewed full SHA to the peeled tag and release run,
   accepts a tag push or a main-only `workflow_dispatch` of `release.yml`
   (a dispatch run's head SHA is the workflow revision, and the build must
   check out the peeled tag), the successful full-CI gate, all four native jobs and
   their build/upload steps, and an exact-SHA manual or canonical main-push CI run with successful
   required jobs and full-suite steps. It compares each original ZIP's SHA-256 to
   the live API's artifact digest before privately and safely extracting it.
   The source blob SHA-1 comparison follows Git's legacy object-ID protocol;
   it is not a collision-resistant signature or independent authentication.
   GitHub API errors, expired/missing artifacts, mismatches or incomplete data
   stop assembly. Artifact metadata does not identify the producing job/attempt:
   **only release run attempt 1 is supported**. A rerun requires a separately
   designed job-bound proof; do not retag or bump a release just to pass this.

   On Linux x86-64, install Python 3.11+, Cargo, and the pinned Python dependency
   in an isolated environment:

   ```bash
   python3 -m venv /path/to/release-venv
   /path/to/release-venv/bin/pip install --require-hashes --only-binary=:all: -r scripts/release-assembly-requirements.txt
   ```

   Download the official [7-Zip 26.05 Linux x64 release](https://github.com/ip7z/7zip/releases/tag/26.05),
   verify its archive SHA-256 is
   `22cf82fcc6eb7474f1d5bb4f02c0f8ebd573a718089d6833dc30f8350a3b232e`,
   extract `7zz` into a local tools directory, and set `ASHLR_MD_7ZZ` to its
   absolute path in a trusted, non-writable-by-others tools directory. The helper
   checks the executable's SHA-256 too; protect it from replacement between the
   check and execution. Then run
   from this checkout, substituting the reviewed values and actual intended
   publication time. The output name must be a simple new basename, not a path;
   output is created only under this checkout’s private `.release-staging/`.
   The checkout and its ancestors must be trusted against concurrent modification:

   ```bash
   /path/to/release-venv/bin/python scripts/assemble-updater.py /path/to/original-zips release-vX.Y.Z \
     --tag vX.Y.Z --source-sha <reviewed-full-sha> --run-id <release-run-id> \
     --pub-date YYYY-MM-DDTHH:MM:SSZ
   ```

   It verifies each staged updater signature using the public key fetched from
   the exact source SHA before inspecting payloads. It checks the Linux AppImage's
   embedded app ELF architecture, but not an embedded app version: Linux version
   evidence is the source-bound CI run and artifact provenance, not runtime
   version proof. `provenance.json` records run/SHA, artifact IDs and ZIP digests,
   and selected entry hashes. It supports stable three-component versions, thin
   macOS archives and the Windows NSIS `.exe` (not MSI). It does not stage DMGs,
   debs, RPMs or MSI installers, prove native OS signing/notarization, or exercise
   an app. Successful helper tests or output alone do not establish release readiness.

2. Match the exact source version in `src-tauri/tauri.conf.json`, `Cargo.toml`
   and `package.json`. Require exactly one updater pair per platform: macOS
   ARM `darwin-aarch64` and Intel `darwin-x86_64` `.app.tar.gz` archives,
   Linux `linux-x86_64` AppImage, and Windows `windows-x86_64` one explicitly
   selected `.exe` or `.msi` (the helper supports only NSIS `.exe`). Each
   needs its matching `.sig`. Reject missing,
   duplicate, wrong-version or wrong-platform assets. Inspect the actual
   artifact inventory rather than assuming names or manifest fragments.
3. Verify **each updater signature cryptographically** against the configured
   public key in `src-tauri/tauri.conf.json` using a trusted Tauri-compatible
   verifier. The helper preserves signature bytes and uses Tauri’s strict
   base64 decoding; it does not trim a trailing newline. The public v0.4.0
   Windows `.sig` observed during compatibility testing had none. A present
   `.sig` or a successful build is not verification. If a
   verifier is unavailable or any signature fails, stop; do not fabricate or
   reuse signatures. Never read or expose the private signing key for assembly.
4. Rename each bundle to its “Publish as” name in §3 before attaching it;
   for example, the RPM becomes `Ashlr_MD_X.Y.Z_x86_64.rpm`. Copy the bytes
   without rebuilding or re-signing, including for architecture-qualified macOS
   archives, and preserve matching `.sig` files. Check hashes before and after
   each rename, reject name collisions and check the intended download URLs.
5. Construct one `latest.json` with the source `version`, a truthful publication
   date and one entry for each of the four Tauri platform keys. Each entry's
   `signature` is the **contents** of its matching `.sig` file, not a URL;
   `url` points to the exact staged updater asset. Independently validate its
   version, platform set, signatures and URLs against the staged inventory.
6. `release-publish.yml` does this after the assemble job itself succeeds on
   attempt 1. It runs the publisher from the default-branch workflow checkout
   and treats the triggering run's artifacts as data. It reuses the annotated
   tag peel and the prepare job's `release-binding` record (`inputs.version`,
   tag and sha), so artifacts built for one tag cannot be published as another.
   It refuses a tag that already has a GitHub Release, and a version that is
   not strictly greater than the latest release. It re-checks hashes and
   signatures, writes `latest.json`, uploads the validated assets, and publishes
   the release for that existing tag. It does not create or move the tag. The
   publish job runs in the existing main-only Production environment.
   A finished assemble run is not replayed when this workflow first reaches
   main. From main, publish that exact run with the same checks:

   ```sh
   gh workflow run release-publish.yml --repo ashlrai/ashlr-md --ref main \
     -f assemble_run_id=RUN_ID
   ```

   Homebrew, winget and the AUR stay manual.

### Advance the release receipt

The README release badge, the `CHANGELOG.md` "Released version" table and the
landing page Download button are generated from
`scripts/freshness/published.json`, not from `package.json`. No workflow
updates that receipt, so until someone does, those three keep naming the
previous release. Once the Release is published and marked Latest, confirm it
and its assets, then advance the receipt in a pull request:

```bash
gh release list -R ashlrai/ashlr-md -L 1      # vX.Y.Z, marked Latest
gh release view vX.Y.Z -R ashlrai/ashlr-md    # every asset in §3 attached
# set "version" in scripts/freshness/published.json to "X.Y.Z", then:
bun run fresh:sync
bun run fresh:check
```

`fresh:sync` rewrites only the marked blocks, and the receipt's version must
match exactly one dated `CHANGELOG.md` heading
([scripts/freshness/README.md](../scripts/freshness/README.md)).

Updater signatures are not Apple Developer ID signing/notarization or Windows
Authenticode. Verify those independently, along with native install, update and
UI behavior on each OS/architecture. The full CI suite covers Linux and macOS,
not Windows; successful CI is not evidence of Windows UI qualification. No
publication or platform qualification follows from assembling a manifest alone.

---

## 5. Post-release: Update the Homebrew Cask

The canonical cask template lives at `packaging/homebrew/ashlr-md.rb`.
The tap repo is **github.com/ashlrai/homebrew-ashlr-md**; create it if it
doesn't exist yet; place the cask at `Casks/ashlr-md.rb` in that repo.

```bash
# 1. Download the new DMG and compute its SHA-256
curl -L \
  "https://github.com/ashlrai/ashlr-md/releases/download/vX.Y.Z/Ashlr_MD_X.Y.Z_aarch64.dmg" \
  -o Ashlr_MD_X.Y.Z_aarch64.dmg
shasum -a 256 Ashlr_MD_X.Y.Z_aarch64.dmg

# 2. Clone the tap repo and update the cask
git clone https://github.com/ashlrai/homebrew-ashlr-md.git
cd homebrew-ashlr-md

# Edit Casks/ashlr-md.rb:
#   version "X.Y.Z"
#   sha256  "<output of shasum above>"

# 3. Commit and push
git add Casks/ashlr-md.rb
git commit -m "Cask update: ashlr-md X.Y.Z"
git push
```

Users install / upgrade with:
```bash
brew tap ashlrai/ashlr-md
brew install --cask ashlr-md
# upgrade:
brew upgrade --cask ashlr-md
```

---

## 6. Post-release: Update the winget Manifest

The manifest templates live at `packaging/winget/`.

```bash
# 1. Download the NSIS installer and compute its SHA-256
curl -L \
  "https://github.com/ashlrai/ashlr-md/releases/download/vX.Y.Z/Ashlr_MD_X.Y.Z_x64-setup.exe" \
  -o Ashlr_MD_X.Y.Z_x64-setup.exe

# macOS/Linux:
shasum -a 256 Ashlr_MD_X.Y.Z_x64-setup.exe
# Windows PowerShell:
# Get-FileHash "Ashlr_MD_X.Y.Z_x64-setup.exe" -Algorithm SHA256

# 2. Copy the three manifests to a versioned folder
mkdir -p manifests/a/ashlrai/AshlrMD/X.Y.Z
cp packaging/winget/ashlrai.AshlrMD.*.yaml \
   manifests/a/ashlrai/AshlrMD/X.Y.Z/

# 3. Replace <VERSION> and <SHA256_NSIS_EXE> in all three files

# 4. Validate locally (requires winget CLI or winget-create)
winget validate --manifest manifests/a/ashlrai/AshlrMD/X.Y.Z/

# 5. Fork https://github.com/microsoft/winget-pkgs and submit a PR
#    adding the three manifests under manifests/a/ashlrai/AshlrMD/X.Y.Z/
```

---

## 7. Post-release: Update the AUR Package

The PKGBUILD template lives at `packaging/linux/aur/PKGBUILD`.

```bash
# 1. Compute SHA-256 of the .deb
shasum -a 256 Ashlr_MD_X.Y.Z_amd64.deb

# 2. Update packaging/linux/aur/PKGBUILD:
#    pkgver=X.Y.Z
#    sha256sums=('<output of shasum above>')

# 3. Clone your AUR repo (first time: create the package at aur.archlinux.org)
git clone ssh://aur@aur.archlinux.org/ashlr-md.git aur-ashlr-md
cp packaging/linux/aur/PKGBUILD aur-ashlr-md/

# 4. Regenerate .SRCINFO (required by AUR)
cd aur-ashlr-md
makepkg --printsrcinfo > .SRCINFO

# 5. Test the build locally
makepkg -si

# 6. Push to AUR
git add PKGBUILD .SRCINFO
git commit -m "Update to X.Y.Z"
git push
```

---

## 8. GitHub Secrets Reference

| Secret | Used by | Required? |
|---|---|---|
| `GITHUB_TOKEN` | Read-only for assembly. The `release.yml` build matrix job still declares `contents: write`, but it never calls the Release API; only the publish job writes the Release, see §4 | Auto-provided |
| `TAURI_SIGNING_PRIVATE_KEY` | Updater `.sig` files | Yes (all legs) |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Updater `.sig` files | Yes (all legs) |
| `APPLE_SIGNING_IDENTITY` | macOS code signing; gates every other `APPLE_*` secret | Optional (without it the bundle is ad-hoc signed and not notarized) |
| `APPLE_CERTIFICATE` | macOS code signing | Optional |
| `APPLE_CERTIFICATE_PASSWORD` | macOS code signing | Optional |
| `APPLE_ID` | macOS notarization, only when `APPLE_SIGNING_IDENTITY` is set | Optional |
| `APPLE_PASSWORD` | macOS notarization, only when `APPLE_SIGNING_IDENTITY` is set | Optional |
| `APPLE_TEAM_ID` | macOS notarization, only when `APPLE_SIGNING_IDENTITY` is set | Optional |

### Generate the Tauri updater keypair (one-time)

```bash
bun run tauri signer generate -w ~/.tauri/ashlr-md.key
# → prints public key (add to tauri.conf.json `plugins.updater.pubkey`)
# → writes private key to ~/.tauri/ashlr-md.key
#   base64-encode and add as TAURI_SIGNING_PRIVATE_KEY secret
```

The updater pubkey is already set in `tauri.conf.json`; the private key must
be in `TAURI_SIGNING_PRIVATE_KEY` before the first real release.

---

## 9. Icon Generation

The canonical icon source is `src-tauri/icons/icon.svg`.

```bash
bun install --frozen-lockfile   # if not already installed
./scripts/generate-icons.sh
git add src-tauri/icons/
git commit -m "chore: regenerate app icons"
```

---

## 10. Release Checklist Summary

- [ ] `src-tauri/tauri.conf.json` version bumped
- [ ] `src-tauri/Cargo.toml` version bumped
- [ ] `package.json` version bumped
- [ ] Sidecar `Cargo.toml` files, `server.json` and `Cargo.lock` bumped to match
- [ ] `CHANGELOG.md` updated
- [ ] Icons regenerated (if SVG changed)
- [ ] Version bump merged to `main`
- [ ] `auto-tag.yml` created tag `vX.Y.Z`; `release.yml` fired
- [ ] All four workflow legs green
- [ ] Assembly succeeded and `release-publish.yml` published the Release (§4)
- [ ] `scripts/freshness/published.json` advanced and `bun run fresh:sync` run (§4)
- [ ] Homebrew tap cask updated (version + sha256)
- [ ] winget manifest PR submitted to `microsoft/winget-pkgs`
- [ ] AUR PKGBUILD updated and pushed
