# Original MD 0.5 native qualification

Two non-required workflows run the original 0.5.0 release artifacts on hosted
runners: `native-qa-windows.yml` on Windows and `native-qa.yml` on Linux. Both
run on every push to `main`, when a release is published, and on manual
dispatch. Neither promotes a release. Windows comes first; the
[Linux probe](#linux-probe) is the last section.

## Windows qualification

The owner approved this bounded Windows install, synthetic document probe, and uninstall job on 2026-11-02. It started as a manual job; `native-qa-windows.yml` now also runs on every push to `main` and when a release is published, besides `workflow_dispatch`. It is not a release promotion, update, notarization, or Windows trust certification.

### Fixed inputs and evidence

The separate `native-qa-windows.yml` workflow uses a standard public `windows-2022` runner, with job-only `contents: read` and `actions: read`. The existing Linux job remains unchanged. No input selects arbitrary source, run, URL, installer or command. Original source is `721b976149ad402cac56205f28bf253603f76535`, release run is `41362219024`, and the original Windows ZIP artifact is `13105824003`.

Preparation reuses the reviewed bounded, fixed-repository metadata API and four-leg provenance checks. All four original ZIP digests are checked, but this job repeats only the Windows NSIS updater signature verification. The exact ZIP member is `release/bundle/nsis/Ashlr MD_0.5.0_x64-setup.exe`; its SHA-256 is `a9009b3dcde484bab7f5d334411a1b014ce20450d1cdf82c6853decb98af8ca6`. The installed `md-opener.exe` must match the original signed installer's embedded PE SHA-256 `9e1e16c40fd6109e0a1e88694c3113dc0ca61f42ee3e3dced2ccd550df902ff1`. That hash was obtained from the retained qualified original NSIS using pinned 7-Zip 26.05, not a rebuild. MSI is present but not exercised.

The preparation token exists only in its step, with no display or application process. The later worker receives an explicit environment allowlist and synthetic HOME, USERPROFILE, APPDATA, LOCALAPPDATA and temporary-directory environment values. Windows KnownFolder API consumers may still use the actual runner profile: the disposable hosted account, not environment variables alone, is the state-isolation boundary. Staging inherits the trusted disposable runner user's Windows ACL; POSIX mode bits are not represented as Windows access control, and this is not a hostile same-user sandbox. Reparse paths and existing staging are rejected. No credentials or personal documents are inputs.

### Installer and native probe

The original Tauri CLI 2.11.2 configuration has no Windows installer override; its default NSIS mode is current-user. The runner must have no existing Ashlr MD uninstall registration. `/S /NS /D=<owned path>` runs the normal silent installer without shortcuts or autorun. The final `/D=` path is deliberately unquoted as required by NSIS. No `/NCRC`, elevation, policy change, UAC or SmartScreen bypass is used. An unexpected prompt or security denial is a failure, not permission to suppress it.

Before installation, the machine WebView2 Runtime registry version must be present and nonzero, and the selected EdgeDriver must match its first three version components. The existing `EDGEWEBDRIVER` is preferred; only the fixed, verified compatibility fallback below may replace it for this probe. Missing or otherwise mismatched dependencies fail before installation; there is no runtime download. Pinned `tauri-driver` 2.1.0 uses that explicit native driver. Actual hosted compatibility remains to be established; listing versions is not a native test pass.

The worker joins a non-inherited Windows Job Object with kill-on-close before spawning any installer, driver or application. A token-free supervisor bounds the entire worker at 300 seconds; worker exit or termination closes its final job handle and kills descendants. Nested-job assignment failures abort before installation. The Windows-only synthetic regression checks actual child and grandchild termination. Individual installer and WebDriver calls also have timeouts; no POSIX signal/alarm assumptions are used.

The application receives the real synthetic Markdown file through startup arguments. The same Linux-qualified read-only DOM script checks the exact heading and Unicode paragraph inside `article.reading-surface`, excluding only its heading-link button from a cloned heading. It does not inject document content or invoke private app internals. The file must remain unchanged. At most bounded synthetic DOM fields and an 8 KiB driver-log tail are printed on failure.

### Cleanup and limits

Uninstall runs in the worker's `finally` block and again if needed in an always-run cleanup step under a separate 90-second owned-job bound. `/S _?=<owned install path>` avoids the uninstaller's copy-and-relaunch behavior. Success requires the app executable and uninstall registration to be absent; the remaining uninstaller may then be removed with owned staging. Failed uninstall leaves evidence and fails the job rather than claiming cleanup. Abrupt runner loss is ultimately contained by disposal of the hosted VM, not a claimed successful uninstaller run.

Preparation reads the stable updater feed (`releases/latest/download/latest.json` on github.com, not the rate-limited API) and requires a plain `X.Y.Z` version that is not the probed 0.5.0. Stable may advance; the invariant is that the original was never promoted to stable. The app's read-only update check is permitted; no update dialog is accepted, feed changed, package promoted or provider action requested. This job does not establish MSI behavior, SmartScreen reputation, Authenticode trust, macOS behavior, file-association interactions, upgrade/rollback, or successful Windows execution before the actual run completes. Standard public-runner compute is free; no larger runner, paid service, artifact upload or cache is introduced.

### Sources

- [Tauri external WebDriver setup](https://v2.tauri.app/develop/tests/webdriver/manual-setup/)
- [Microsoft WebView2 WebDriver matching](https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/webdriver)
- [Microsoft Runtime distribution and detection](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)
- [Original CLI 2.11.2 NSIS template](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.11.2/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi)
- [NSIS command-line syntax](https://nsis.sourceforge.io/Docs/Chapter3.html)
- [Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)
- [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

### Pinned compatibility fallback

The observed hosted machine has WebView2 `131.0.2903.86` while its bundled
EdgeDriver is `156.0.4314.42`. The token-free preflight may download only
`https://msedgedriver.microsoft.com/131.0.2903.86/edgedriver_win64.zip`, and only
for the `131.0.2903` runtime build. It does not install or update WebView2.
The archive SHA-256 is
`16ad3ea073e26f0000d1315e0a851eeb44b2754c66d47652e265cce5dea662af`;
the extracted executable SHA-256 is
`c34a6b22814a18599f2a67bef922ba879ae44158f216d4d2df797d293f545665`.
These identify independently retrieved official bytes, not an official checksum feed.
Before executing even `--version`, Windows must validate the executable's
Authenticode status, exact Microsoft Corporation signer and code-signing EKU.
The download has no proxy, redirects, artifact token or dynamic version lookup;
archive inventory, sizes and digests are checked before exclusive extraction.
A separate exclusively created runner-temporary directory is cleaned by the
always-run cleanup step, including after a partial download. The native worker
never downloads a driver: it rechecks the retained digest, signature and version.
An unsupported runtime fails closed. This does not establish the application's
Authenticode reputation or relax SmartScreen, UAC, certificate or TLS settings.

Signature verification allows up to 90 seconds within the unchanged two-minute
preflight step. Fixed stage markers distinguish shell startup, trust-check entry
and trust-check return. Diagnostics include only those markers, elapsed time,
a recognized signature status (otherwise `unknown`), and signer/EKU match booleans;
never raw PowerShell output or certificate contents. A timeout remains failure, not evidence of an invalid signature
or permission to execute. Certificate/revocation checks are not disabled.
While the pinned archive downloads, a best-effort `Get-AuthenticodeSignature`
on the runner's bundled Microsoft driver runs concurrently with no captured
output; it only warms cold machine CTL/chain caches so the pinned check is
usually local, is never consulted, and is always terminated before provisioning
returns. The pinned driver's own full verification and its bound are unchanged.

### Failure diagnostics

A failed phase also prints one hosted-runner `::error` annotation, so the reason is
readable from the run page and the check-run annotations API without the job log
(run 43991582185 showed only "Process completed with exit code 1"). The annotation
carries the phase and either a literal reason written in the harness scripts
(`require()`, `fail()` or a direct raise in `native-qa-windows.py`, `native-qa.py`
and `release-provenance.py`) or, for any other exception, its class name alone:
subprocess, OS and provider errors can hold paths, argv or captured output. A
failed CLI startup scenario and a failed UIA helper phase each add one `::warning`
with the same fixed vocabulary. Annotations change no verdict.

A failed exact-content check now additionally reports only bounded synthetic
window state: title (128 characters), location origin/path (256, no query or
fragment), ready state, Tauri-presence and root booleans, body text (512), and
article/frame counts capped at 100. The unchanged content oracle still decides
success; diagnostic observations cannot make a wrong document pass.
Tauri driver 2.1.0 maps `tauri:options.args` to Edge `ms:edgeOptions.args`, which
Microsoft documents as application arguments when launching WebView2. Original
721b source buffers CLI paths at setup and drains them after frontend mount.
These contracts do not prove the cause of the observed empty heading/paragraph.
Cleanup errors report only the failed owned relative path and file-type,
read-only/reparse flags. As in merged #640, owned regular files and directories
may have only their DOS read-only bit cleared after WinError 5 from removal, then
that same removal is retried once. Other attributes remain unchanged. This covers
shell-folder parents and metadata files such as desktop.ini without guessing each
successive folder name. The helper itself requires one of the two fixed, selected
artifact/driver staging roots and validates its canonical nonreparse identity.
Root itself, escaping paths, reparse targets/ancestors, other errors and special
file types cannot trigger attribute changes. No ACL/security-policy change occurs.
A failed retry remains a failed cleanup. Tests cover the complete synthetic shell
folder chain as an example, regular-file cleanup, and root/containment negatives.

Before creating a WebDriver session, the probe verifies that the original installer
left no running instance of the exact installed executable inside its owned job.
This mandatory guard uses `QueryInformationJobObject` (complete list, maximum 256)
and `QueryFullProcessImageNameW` with limited-query handles, not PowerShell/CIM.
Windows case-insensitive image comparison is applied only to the qualified installed
path; handles are closed and incomplete/failed inspection remains a failure.
Before artifact preparation, a token-free optional CIM self-query checks availability
with the unchanged 20-second budget. Only timeout/exit/launch/shape failure classes
are reported, never captured output. Unavailable argv diagnostics do not block the
original DOM scenario. If available, the later query selects one verified owned PID,
rechecks identity/job membership after querying, and parses its command line with
the Windows API. No unsupported remote-memory/PEB inspection is used.
Only the argument count and exact/prefixed/quoted synthetic-fixture match booleans
are printed. Raw arguments, process environment and unrelated processes are never
logged. A missing or ambiguous observation is reported as unavailable, not proof
that the app received its file. The exact startup content oracle remains unchanged;
no second launch, UI bypass or application IPC injection substitutes for it.

### Distinct real Open-file UI scenario

Run 41404877693 passed installation, original PE identity, native window launch,
uninstall and staging cleanup, but the startup fixture was not opened. The optional
CIM query timed out, so delivery of the CLI argument remains unproven. This failure
must not be relabeled as a successful CLI startup test.

The bounded additional scenario uses the original app's visible **Open a file**
button (`src/components/Welcome.tsx` at original 721b) through standard WebDriver
Element Click. Its original `src/lib/openFile.ts` handler opens the real Tauri native
Markdown picker. No script invokes an app API or changes the document store.
Built-in .NET UI Automation then selects only the verified owned app PID's unique
enabled `#32770` dialog (modality is observed, not required) among immediate desktop
children and one child-window level beneath those exact-owned-PID windows. Entries
are deduplicated by nonzero HWND, with RuntimeId used for handle-less elements.
Distinct HWNDs use `GetAncestor(GA_ROOT)` to identify a nested native dialog even
when UIA exposes it as a sibling or beneath an intermediate provider element.
Only another enabled, exact-PID `#32770` candidate can be the accepted root;
independent dialogs and unknown roots remain ambiguous. A top-level popup is
also collapsed when its direct `GetWindow(GW_OWNER)` is another such candidate
(run 44055299673 reported `ambiguous-dialog`). `GA_ROOTOWNER` is never
used because independent popups may share an application owner. Failed ancestry queries retry
within the existing dialog deadline. Handle-less elements retain the direct UIA
child fallback. Discovery never searches desktop descendants or WebView content.
The actual-source regression runs with `pwsh -NoProfile -File
scripts/test-native-qa-open-dialog.ps1` on any OS, using synthetic provider/native
calls. See [native parent versus owner ancestry](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getancestor).
Ambiguity diagnostics include at most eight fixed ancestry labels (`root`,
`nested`, `owned`, `outside`, `handleless`, `query-failed`), without handles or titles, so a
future failure distinguishes independent windows from provider nesting.
If several enabled exact-PID `#32770` candidates still remain, the helper narrows to the one
containing exactly one filename Edit (polled for up to 5 seconds while controls populate;
runs 44059630934 and 44063864477 still reported `ambiguous-dialog`). Zero or several such candidates, or any
provider failure, stay ambiguous. If nested candidates all report the same Edit
(identical RuntimeId), the one exposing exactly one confirm Button ID 1 is the picker; candidates sharing that same button are one picker, distinct buttons stay ambiguous.
Within that dialog it requires the unique enabled filename Edit control identified
by automation ID 1148 (or its ComboBox parent), writable ValuePattern and exact path
readback, followed by the unique enabled Button ID 1 and InvokePattern. These
native control IDs/patterns are expectations to qualify, not already observed proof;
missing or ambiguous controls fail closed without another input technique.

Assembly availability is checked token-free before artifact preparation. No tool,
service, UIAccess permission, Developer Mode, input-injection fallback or execution
policy change is added. The helper receives only the owned PID/app and canonical
synthetic fixture/ready paths. Its complete subprocess lifetime is bounded at 60
seconds, including startup, with a 30-second readiness ceiling and 25-second dialog
polling window. The unchanged 300-second worker ceiling still applies to the whole
scenario; timeouts kill the helper, and existing owned-Job cleanup/uninstall remains.
No private desktop text, full tree, raw argv or provider error is logged.

After real UI selection, the unchanged exact heading/Unicode DOM oracle and fixture
integrity assertion must pass. Logs and the temporary `scenario-results.json`
separately distinguish failed CLI startup from a passed real-Open UI scenario. A job
that passes this added scenario does not establish CLI correctness or release readiness.

References: [WebDriver Element Click](https://www.w3.org/TR/webdriver/#element-click),
[Microsoft UIA file dialogs](https://learn.microsoft.com/en-us/windows/apps/dev-tools/winapp-cli/ui-automation#file-dialog-interaction),
[ValuePattern](https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.valuepattern.setvalue),
[InvokePattern](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/invoke-a-control-using-ui-automation).

#### One bounded dialog-identity observation

Run 41407111469 passed UIA assembly preflight, but the real Open attempt stopped
in the dialog-identification phase before filename or confirmation. That phase
alone does not distinguish a missing picker from a provider exception. One bounded
read-only diagnostic reports at most eight exact-owned-PID windows in total:
class (64 restricted ASCII characters), enabled flag, WindowPattern availability
and modal boolean. It never records titles, text, paths, handles or other processes.
Fixed query/inspect/select/wait stages and provider-error/not-found/ambiguous/
count-overflow/ownership reasons distinguish provider limitations from absence.
A transient provider exception inside one poll retries within the unchanged
25-second deadline instead of ending the poll early; the fixed count-overflow,
ownership and ambiguity violations still abort immediately. Every failure also
emits one allowlisted `qa-uia-detail:` throw-reason marker, so input, filename
and confirmation phases report which fixed check failed; provider exception
text never matches the allowlist and is never printed. Malformed or oversized
observations are not printed. Existing dialog identity, filename and
confirmation predicates are unchanged; observation cannot authorize
input. If this attempt establishes no supported reliable dialog identity, retain
the failed CLI and blocked UI qualification instead of repeatedly relaxing selectors.

The first bounded observation (41408781729) exposed a separate diagnostic bug:
PowerShell's case-insensitive automatic `$Matches` variable collided with the
helper's candidate-array name. Scalar regex class validation overwrote that array,
so a non-dialog `TauriWindow` could be selected as a string and fail strict property
access. An actual standalone PowerShell 7.6.9 reproduction confirmed this behavior;
renaming the candidate collection avoids it. The durable PowerShell regression
executes the real helper's selection block with synthetic provider stand-ins,
covering ordinary windows, one enabled owned dialog (modality observed, not required), disabled and ambiguous cases.
It runs under built-in Windows PowerShell before artifact preparation. This tests
language semantics, not native UIA compatibility. The earlier pre-diagnostic picker
failure remains unexplained; only one corrected bounded observation is justified.

Run 41410805380 then observed exactly one disabled `Tauri Window`, no direct
desktop dialog, and `not-found` at the end of the dialog deadline. This is consistent
with an owned picker being exposed beneath its disabled owner. Microsoft documents
that UIA providers can [assign a logical parent to a popup](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-serversideprovider#assigning-a-new-parent),
so requiring every dialog to be a desktop child can miss a real picker. Discovery
now checks one child-window level beneath the verified PID's desktop windows using
the same PID and Window conditions. The eight-window cap applies to both levels
together; foreign ownership, overflow and multiple enabled dialogs still fail.
The PowerShell regression reproduces the desktop-only miss and exercises the real
discovery code with that owned-child layout, either modality flag, both ambiguity
layouts, and ownership/count/traversal boundaries. Later hosted runs qualified the
real Open scenario; see [Current result](#current-result).

The same run's always-run cleanup step succeeded. Its read-only AppData and Desktop
messages describe recovered WinError 5 removal attempts, covered by the existing
single-retry tests, rather than an additional cleanup failure.

### Current result

Every run since 2026-11-18 has passed. The last failure, run 44391808816,
stopped at "Prepare and verify original artifacts": the unauthenticated
`api.github.com` `/releases/latest` read returned 403 under the shared hosted-runner
rate limit. #1956 replaced it with the `releases/latest/download/latest.json`
updater feed on github.com, and the next push run passed.

The "Install probe and uninstall without artifact token" step now passes too. In
run 44652172121 it logs a warning that the CLI startup scenario failed, then
`PASS: distinct real Open-file UI scenario matched original native Unicode DOM.
CLI startup remains failed.` So the real Open-file scenario is qualified on a
hosted runner. The original 0.5.0 app still does not show its startup fixture,
and the probe reports that as a warning annotation, not a job failure.

## Linux probe

`native-qa.yml` is a fixed-input qualification of original release run 41362219024, source `721b976149ad402cac56205f28bf253603f76535` (tag `v0.5.0`). It is not an installer/updater test or a release-readiness claim. The owner approved adding and running this read-only artifact-access job as a manual job on 2026-11-02; it now uses the same triggers as the Windows job, with the same read-only permissions. The approval does not authorize release promotion, write permissions or other test targets.

### Approved scope

One standard public GitHub-hosted ubuntu-22.04 QA job using the existing ephemeral GITHUB_TOKEN with **contents:read and actions:read only**, to retrieve original MD 0.5 Actions artifacts and run a bounded Linux AppImage/WebView smoke. No new credential, write permission, paid/larger runner, release/upload/feed change, user machine or provider action. Existing CI permissions remain unchanged.

A new run needs explicit cross-run read access (`actions: read`) to retrieve the original ZIPs; the release gate's own `actions: read` is not inherited by another job. Do not embed signed URLs, transfer connector credentials, publish assets early or recreate credentials to avoid that approval.

### What it does

All four original ZIPs are read (~368 MB) so the existing authoritative four-leg provenance verifier is reused without relaxing its contract. ZIP API sizes/digests, exact tag/run/SHA/jobs/full CI and source public key are checked. Because 0.5.0 is a long-published, superseded release, the verifier's publish-time replay/downgrade check is turned off for this job only (`check_release_state=False` in `scripts/native-qa.py`). Only the named Linux AppImage/signature are materialized, without extracting archive paths. Its known qualified SHA256 and cryptographic updater signature must match before execution. Only the Linux updater signature is reverified in this probe; checking four ZIPs/provenance is not a fresh check of all four payload signatures. It executes that original AppImage, not a rebuild or extracted substitute. A standard external tauri-driver session must expose actual heading/Unicode paragraph DOM from the synthetic argv file. Failure/timeout remains failure; no sandbox-disable or FUSE fallback. The driver/application process group is cleaned up and temporary files removed.

Fresh HOME/XDG/private DBus and an allowlisted app environment exclude CI tokens, provider keys and endpoint overrides. No external-image/link fixture or watched folder is configured. The app's ordinary public update metadata GET is permitted. The Linux job does not check which version the stable feed names (stable has advanced past 0.5.0, so the app may see a newer version); no Install dialog is accepted. Provider detection may GET local Ollama metadata; no generation is requested. Default indexing is off and activation/metrics state stays local. No OS firewall, TLS, proxy, Gatekeeper, CSP or signature policy changes. Authenticated preparation runs in its own workflow step and exits before the later token-free DBus/Xvfb/probe step starts. The probe refuses a token in its environment. This is not a hostile-code sandbox against the same runner UID or GitHub runner service. Fixed private staging is exclusively created; preparation publishes its path before verification so the always-cleanup step removes failed preparation too. A collision never receives an ownership output and is not removed.

### Pins and limits

Actions use existing repository commit pins; Rust 1.99.1, Python 3.12.14, tauri-driver 2.1.0 with its packaged lock, and the existing locked signature verifier. No JS/Python third-party dependency added. System packages follow Ubuntu 22.04's signed security repositories and their actual versions are printed; **these OS package versions are not hard-pinned/reproducible**, and no claim otherwise is made. Native probe is 120 seconds, workflow 20 minutes. No cache or artifact upload; small output remains job logs.

The synthetic tests in `scripts/test-native-qa.py` verify oracle rejection, environment cleanup, ZIP/path safety and cleanup on fake-driver success/failure; they are not GUI evidence. The GUI evidence is the hosted job, which passes on `main`. Installing/uninstalling on Linux, actual updates/rollback, macOS trust/notarization and instrumented WKWebView tests remain separate.

Sources: [download-artifact across runs](https://github.com/actions/download-artifact#download-artifacts-from-other-workflow-runs-or-repositories), [Tauri WebDriver setup](https://v2.tauri.app/develop/tests/webdriver/manual-setup/), [Tauri WebDriver in CI](https://v2.tauri.app/develop/tests/webdriver/ci/), [GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).
