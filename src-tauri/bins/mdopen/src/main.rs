//! `mdopen` — open a Markdown file in Ashlr MD from any terminal or agent.
//!
//! Usage:
//!   mdopen <file.md>          open a file (read mode)
//!   mdopen --edit <file.md>   open in edit mode
//!   mdopen -                  read from stdin, write to a temp file, then open
//!   mdopen -- <file.md>       `--` ends flags, for names starting with `-`
//!   mdopen --help             print this help text
//!   mdopen --version          print the version
//!
//! The tool resolves the path to an absolute path. When Ashlr MD is running
//! it asks the app to open it over the loopback IPC channel (`POST /open`, see
//! [`ipc`]), which needs no URL-scheme registration. Otherwise it percent-
//! encodes the path and invokes the OS-appropriate command to open the
//! `mdopener://open?path=…` URL, which cold-starts the app.
//!
//! OS-specific URL launcher:
//!   macOS   — `open <url>`
//!   Linux   — `xdg-open <url>`, else `gio open <url>`
//!   Windows — `rundll32 url.dll,FileProtocolHandler <url>`
//!
//! This binary is intentionally tiny: std only + urlencoding.  It is bundled
//! as a Tauri sidecar and also installed to /usr/local/bin or ~/.local/bin
//! (macOS/Linux) or %USERPROFILE%\.local\bin (Windows) by the in-app
//! **Install mdopen** button (Preferences, Command-line tool).

use std::path::{Path, PathBuf};
use std::process;
use std::time::Duration;

mod ipc;
mod launch;

/// How long the CLI waits for the OS launcher before reporting "not confirmed".
const CLI_DEADLINE: Duration = Duration::from_secs(10);
/// The hook runs inside the agent's turn, so it waits less.
const HOOK_DEADLINE: Duration = Duration::from_secs(5);

/// A panic said in one plain line, instead of the default
/// "thread 'main' panicked at …, src/…:LINE:COL" (and its backtrace under
/// RUST_BACKTRACE): a crash message that names internals, not a next step.
/// `RUST_BACKTRACE=1` keeps the default hook — the Rust `--debug` switch —
/// so the full report with location and backtrace is still reachable.
fn install_quiet_panic_hook() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if std::env::var_os("RUST_BACKTRACE").is_some_and(|v| v != "0") {
            default(info);
        } else {
            eprintln!("mdopen: internal error: {}", panic_text(info.payload()));
        }
    }));
}

/// The message a `panic!` carried (`panic!("boom")` → "boom"), or "panic"
/// for a non-string payload: no location, no backtrace.
fn panic_text(payload: &(dyn std::any::Any + Send + 'static)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "panic".to_string()
    }
}

fn main() {
    install_quiet_panic_hook();

    // `std::env::args` panics on an argument that is not valid UTF-8 (exit
    // 101 and a backtrace, even under `--hook`), so the arguments are read
    // as OS strings and judged here.
    let (args, not_utf8) = utf8_args(std::env::args_os().skip(1));

    // Asked-for help wins over every other flag, `--hook` included, so
    // `mdopen --hook --help` prints the help instead of waiting on stdin.
    if wants_help(&args) {
        process::exit(print_stdout(HELP));
    }

    // Hook mode: read the Claude Code PostToolUse JSON from stdin and open the
    // written Markdown file in Ashlr MD. Exits 0 so it never blocks the
    // agent, whatever the payload looks like. Only a hook command with other
    // arguments is refused (exit 1, which Claude Code reports without
    // blocking): the payload comes on stdin, so an argument is a config
    // mistake that used to be ignored in silence.
    if is_hook(&args) {
        if let Some(msg) = hook_extra_args(&args) {
            eprintln!("mdopen: {msg}");
            process::exit(1);
        }
        run_hook();
        process::exit(0);
    }

    if let Some(arg) = not_utf8 {
        eprintln!("mdopen: {}", not_utf8_message(&arg));
        process::exit(1);
    }

    let (mode, target) = match parse_args(&args) {
        Ok(Cli::Help) => {
            // Asked-for help is the command's output: stdout, exit 0.
            process::exit(print_stdout(HELP));
        }
        Ok(Cli::Version) => {
            process::exit(print_stdout(&format!("{}\n", version_line())));
        }
        Ok(Cli::Usage) => {
            // No file to open is bad usage: a script that ran `mdopen` with an
            // empty variable must not read the help as a successful open.
            eprint!("{HELP}");
            process::exit(1);
        }
        Ok(Cli::Open { mode, target }) => (mode, target),
        Err(msg) => {
            eprintln!("mdopen: {msg}");
            eprintln!("Run `mdopen --help` for usage.");
            process::exit(1);
        }
    };

    // Handle stdin mode: `-` reads from stdin and writes to a temp file.
    let from_stdin = target == Target::Stdin;
    let resolved: PathBuf = match target {
        Target::Stdin => read_stdin_to_temp(),
        Target::File(path) => match resolve_file(&path) {
            Ok(p) => p,
            Err(msg) => {
                eprintln!("mdopen: {msg}");
                process::exit(1);
            }
        },
    };

    match open_in_app(&resolved.to_string_lossy(), mode, CLI_DEADLINE, true) {
        Ok(OpenOutcome { opened, warning }) => {
            // Reported like an unconfirmed open: on stderr, exit 0, since
            // the file did reach the launcher.
            if let Some(w) = warning {
                eprintln!("mdopen: {w}");
            }
            if let Opened::Unconfirmed(note) = opened {
                eprintln!("mdopen: {note}");
            }
        }
        Err(NotOpened { msg, maybe_later }) => {
            // Nothing will ever read the piped content: do not leave it behind
            // in the temp dir. Unless the app may still open it (it was
            // reached but did not answer in time), when removing it would
            // turn a slow open into a failed one.
            if from_stdin && !maybe_later {
                let _ = std::fs::remove_file(&resolved);
            }
            eprintln!("mdopen: {msg}");
            process::exit(1);
        }
    }
}

/// Write `text` to stdout and return the exit status. `print!` panicked
/// when stdout could not be written (exit 101 and a backtrace): a reader
/// that closed early (`mdopen --help | head -1`) is not an error, so that
/// exits 0 in silence, and any other failure (a full disk) is reported on
/// stderr with exit 1.
fn print_stdout(text: &str) -> i32 {
    use std::io::Write as _;
    let mut out = std::io::stdout().lock();
    match out.write_all(text.as_bytes()).and_then(|()| out.flush()) {
        Ok(()) => 0,
        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => 0,
        Err(e) => {
            eprintln!("mdopen: cannot write to stdout: {e}");
            1
        }
    }
}

/// The arguments as strings (an argument that is not valid UTF-8 replaced
/// lossily, so flags around it still parse), and the first such argument
/// lossily, if any.
fn utf8_args(os_args: impl Iterator<Item = std::ffi::OsString>) -> (Vec<String>, Option<String>) {
    let mut not_utf8 = None;
    let args = os_args
        .map(|a| match a.into_string() {
            Ok(s) => s,
            Err(a) => {
                let lossy = a.to_string_lossy().into_owned();
                not_utf8.get_or_insert_with(|| lossy.clone());
                lossy
            }
        })
        .collect();
    (args, not_utf8)
}

/// The usage error for an argument that is not valid UTF-8 (shown lossily).
/// Ashlr MD takes paths as UTF-8 text, over IPC and in the `mdopener://`
/// URL, so such a path could only ever name some other file.
fn not_utf8_message(lossy: &str) -> String {
    format!(
        "the argument {lossy:?} is not valid UTF-8, so it cannot be opened: \
         Ashlr MD opens paths that are valid UTF-8. Rename the file and run mdopen again."
    )
}

/// The arguments before a `--` end-of-flags marker (all of them if none).
fn flag_args(args: &[String]) -> &[String] {
    let end = args.iter().position(|a| a == "--").unwrap_or(args.len());
    &args[..end]
}

/// Whether the command line asks for the help (`--help` or `-h` before any
/// `--`). It wins over every other flag, `--hook` included.
fn wants_help(args: &[String]) -> bool {
    flag_args(args).iter().any(|a| a == "--help" || a == "-h")
}

/// Whether the command line asks for `--hook` mode.
fn is_hook(args: &[String]) -> bool {
    flag_args(args).iter().any(|a| a == "--hook")
}

/// The usage error for a `--hook` command line with anything besides
/// `--hook` (a trailing `--` alone is harmless), or `None`. `mdopen --hook
/// notes.md` used to ignore `notes.md` and read stdin as usual.
fn hook_extra_args(args: &[String]) -> Option<String> {
    let mut extra: Vec<&str> = args
        .iter()
        .map(String::as_str)
        .filter(|a| *a != "--hook")
        .collect();
    if extra.last() == Some(&"--") && extra.iter().filter(|a| **a == "--").count() == 1 {
        extra.pop();
    }
    if extra.is_empty() {
        return None;
    }
    let list = extra
        .iter()
        .map(|a| format!("{a:?}"))
        .collect::<Vec<_>>()
        .join(" ");
    Some(format!(
        "--hook takes no other arguments, got {list}: it reads the Claude Code \
         PostToolUse payload on stdin. Make the hook command `mdopen --hook`, \
         or run `mdopen <file.md>` to open a file."
    ))
}

/// What the command line asks for (everything except `--hook`).
#[derive(Debug, PartialEq, Eq)]
enum Cli {
    Help,
    /// No arguments at all: the help, as a usage error.
    Usage,
    Version,
    Open {
        mode: Option<&'static str>,
        target: Target,
    },
}

/// What to open: stdin (a `-` before any `--`), or a file path. After `--`,
/// `-` is a file named `-`, so `mdopen -- -` opens that file.
#[derive(Debug, PartialEq, Eq)]
enum Target {
    Stdin,
    File(String),
}

/// Parse the non-hook command line. `Err` carries a one-line usage error.
fn parse_args(args: &[String]) -> Result<Cli, String> {
    if args.is_empty() {
        return Ok(Cli::Usage);
    }
    if wants_help(args) {
        return Ok(Cli::Help);
    }
    if flag_args(args)
        .iter()
        .any(|a| a == "--version" || a == "-V")
    {
        return Ok(Cli::Version);
    }
    let mut mode = None;
    // Each positional with whether it came after `--`.
    let mut positional: Vec<(&str, bool)> = Vec::new();
    let mut flags_done = false;
    for arg in args {
        if flags_done {
            positional.push((arg, true));
            continue;
        }
        match arg.as_str() {
            // `--` ends flags, so `mdopen -- -notes.md` opens `-notes.md`.
            "--" => flags_done = true,
            "--edit" | "-e" => mode = set_mode(mode, "edit")?,
            "--read" | "-r" => mode = set_mode(mode, "read")?,
            flag if flag.starts_with('-') && flag != "-" => {
                return Err(unknown_flag(flag));
            }
            other => positional.push((other, false)),
        }
    }
    match positional.as_slice() {
        [] => Err("no file specified; pass the Markdown file to open, e.g. `mdopen notes.md` (or `-` to read stdin)".to_string()),
        // `mdopen "$FILE"` with an empty variable used to come back as
        // `cannot resolve path "": No such file or directory`.
        [(one, _)] if one.trim().is_empty() => {
            Err("the file path is empty (an unset shell variable?); pass the Markdown file to open, e.g. `mdopen notes.md`".to_string())
        }
        [("-", false)] => Ok(Cli::Open {
            mode,
            target: Target::Stdin,
        }),
        [(one, _)] => Ok(Cli::Open {
            mode,
            target: Target::File((*one).to_string()),
        }),
        // Opening only the first and silently dropping the rest would hide a
        // typo or a missing file from the caller.
        many => Err(format!(
            "expected one file, got {}; run mdopen once per file, e.g. `for f in a.md b.md; do mdopen \"$f\"; done`",
            many.len()
        )),
    }
}

/// The flags `mdopen` takes, long form.
const LONG_FLAGS: [&str; 5] = ["--edit", "--read", "--hook", "--help", "--version"];

/// The usage error for an unknown `flag`, with the flag it was probably
/// meant to be (`--hok`, `-edit`, `--Edit`) or, for what looks like a file
/// name (`-notes.md`), how to pass it. A misspelled `--hook` in a hook
/// command failed with only "unknown flag" on every tool call. A value
/// given with `=` (`--edit=yes`; no flag takes one) is left out of the
/// comparison, so it is still told the flag it meant.
fn unknown_flag(flag: &str) -> String {
    let name = flag.split_once('=').map_or(flag, |(name, _)| name);
    let norm = format!("--{}", name.trim_start_matches('-').to_ascii_lowercase());
    let near = LONG_FLAGS
        .iter()
        .map(|f| (edit_distance(&norm, f), *f))
        .filter(|(d, _)| *d <= 2)
        .min_by_key(|(d, _)| *d)
        .map(|(_, f)| f);
    match near {
        Some(f) => format!("unknown flag: {flag} (did you mean {f}?)"),
        None if flag.contains(['.', '/', '\\']) => format!(
            "unknown flag: {flag} (to open a file whose name starts with `-`, \
             run mdopen -- {flag})"
        ),
        None => format!("unknown flag: {flag}"),
    }
}

/// Levenshtein distance between two short strings.
fn edit_distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut cur = vec![i + 1; b.len() + 1];
        for (j, cb) in b.iter().enumerate() {
            let cost = usize::from(ca != *cb);
            cur[j + 1] = (prev[j] + cost).min(prev[j + 1] + 1).min(cur[j] + 1);
        }
        prev = cur;
    }
    prev[b.len()]
}

/// Record a `--edit`/`--read` flag. Both on one command line used to open
/// in whichever came last, silently dropping the other; now that is a usage
/// error. Repeating the same flag is harmless.
fn set_mode(
    current: Option<&'static str>,
    wanted: &'static str,
) -> Result<Option<&'static str>, String> {
    match current {
        Some(m) if m != wanted => Err("--edit and --read conflict; pass one of them".to_string()),
        _ => Ok(Some(wanted)),
    }
}

/// `mdopen <version>`, the crate version (kept in step with the app's).
fn version_line() -> String {
    format!("mdopen {}", env!("CARGO_PKG_VERSION"))
}

/// Resolve `target` to an absolute path of an existing regular file that is a
/// Markdown document and not a dotfile (checked after resolving symlinks),
/// the only files the app opens.
fn resolve_file(target: &str) -> Result<PathBuf, String> {
    resolve_file_in(target, ipc::home_dir().as_deref())
}

/// [`resolve_file`] with `home` as the home directory.
fn resolve_file_in(target: &str, home: Option<&Path>) -> Result<PathBuf, String> {
    // `~/notes.md` in quotes (or from a script's `FILE="~/notes.md"`) reaches
    // mdopen unexpanded, and was looked for in a folder named `~` under the
    // working directory. A file that is really there by that name still wins.
    let looked_up = match home_relative(target, home) {
        Some(home) if std::fs::symlink_metadata(target).is_err() => home,
        _ => PathBuf::from(target),
    };
    let p = std::fs::canonicalize(&looked_up)
        .map_err(|e| missing_or_unresolved(target, &looked_up, &e))?;
    // A link into a folder whose name is not UTF-8: the app was handed the
    // lossy spelling of the target, a path that names no file.
    if p.to_str().is_none() {
        return Err(format!(
            "{target:?} resolves to {}, which is not valid UTF-8, so it cannot be opened: \
             Ashlr MD opens paths that are valid UTF-8. Rename the file or folder and run \
             mdopen again.",
            p.display()
        ));
    }
    if p.is_dir() {
        return Err(format!(
            "{target:?} is a directory. Open a Markdown file inside it, for example by running `mdopen notes.md` from that directory."
        ));
    }
    if !p.is_file() {
        return Err(format!("{target:?} is not a regular file (a socket, device or pipe?); pass a Markdown file, or pipe its text in with `cat notes.md | mdopen -`"));
    }
    if !is_markdown_document_name(&p) {
        // `notes.md` linking to `.env` used to be called "not a Markdown
        // document" by its own, Markdown, name; the error names the target.
        let what = if is_markdown_document_name(Path::new(target)) {
            format!("{target:?} links to {}, which", p.display())
        } else {
            format!("{target:?}")
        };
        // `.plan.md` used to be called "not a Markdown document" too, though
        // its extension is; what stops it is the leading dot.
        if has_markdown_extension(&p) {
            return Err(format!(
                "{what} is a dotfile: Ashlr MD does not open files whose names start \
                 with \".\". Rename it without the leading dot to open it"
            ));
        }
        return Err(format!(
            "{what} is not a Markdown document: Ashlr MD opens .{} files that are not dotfiles",
            MD_EXTENSIONS.join(", .")
        ));
    }
    Ok(p)
}

/// The error for a `target` that does not resolve. A missing file used to read
/// `cannot resolve path "nope.md": No such file or directory (os error 2)`,
/// which did not say where mdopen looked; it now says the file does not exist
/// and names the absolute path. Other failures keep the OS reason.
fn missing_or_unresolved(target: &str, looked_up: &Path, e: &std::io::Error) -> String {
    if e.kind() != std::io::ErrorKind::NotFound {
        return format!("cannot resolve path {target:?}: {e}. Check that you can read every folder on the way (`ls -ld` on each) and fix its permissions, or copy the file somewhere you can");
    }
    match std::path::absolute(looked_up) {
        Ok(abs) if abs.as_os_str() != target => {
            format!("{target:?} does not exist (looked for {})", abs.display())
        }
        _ => format!("{target:?} does not exist"),
    }
}

/// `target` with a leading `~` (alone, or before `/`, or `\` on Windows) as
/// `home`, as a shell would have expanded it; `None` for any other path
/// (`~user/x.md` and a `~` later in the path are left as they are) or when
/// there is no home directory. The MCP server expands `~` the same way.
fn home_relative(target: &str, home: Option<&Path>) -> Option<PathBuf> {
    let rest = target.strip_prefix('~')?;
    let sep = rest.starts_with('/') || (cfg!(windows) && rest.starts_with('\\'));
    if !rest.is_empty() && !sep {
        return None;
    }
    let rest = rest.trim_start_matches(['/', '\\']);
    let home = home?;
    Some(if rest.is_empty() {
        home.to_path_buf()
    } else {
        home.join(rest)
    })
}

/// Whether the (resolved) path's file name is one the app opens: a Markdown
/// extension and not a dotfile.
fn is_markdown_document_name(p: &Path) -> bool {
    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
    has_markdown_extension(p) && !name.starts_with('.')
}

/// Whether the path's file name has a Markdown extension (dotfile or not).
fn has_markdown_extension(p: &Path) -> bool {
    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| MD_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Extensions the app opens (mirrors `MD_EXTENSIONS` in src-tauri/src/document.rs).
const MD_EXTENSIONS: &[&str] = &["md", "markdown", "mdown", "mkd", "mdx"];

/// Read stdin into a temp `.md` file and return its path.
fn read_stdin_to_temp() -> PathBuf {
    use std::io::IsTerminal as _;

    // Typed input: say how to finish, rather than waiting for EOF in silence.
    if let Some(hint) = stdin_hint(std::io::stdin().is_terminal()) {
        eprintln!("mdopen: {hint}");
    }
    let content = read_capped(std::io::stdin().lock(), MAX_STDIN_BYTES).unwrap_or_else(|msg| {
        eprintln!("mdopen: {msg}");
        process::exit(1);
    });
    if let Err(msg) = check_stdin_content(&content) {
        eprintln!("mdopen: {msg}");
        process::exit(1);
    }

    write_new_temp(&std::env::temp_dir(), &content).unwrap_or_else(|e| {
        eprintln!(
            "mdopen: failed to write the temp file for stdin: {e}. Free space in {} or point TMPDIR at a writable folder (`TMPDIR=$HOME mdopen -`), or save the text to a file and open that",
            std::env::temp_dir().display()
        );
        process::exit(1);
    })
}

/// Most bytes `mdopen -` reads from stdin: the 16 MiB document limit the app
/// accepts in one IPC request and the MCP server reads from disk
/// (`MAX_DOCUMENT_BYTES` in mdopener-mcp). Stdin used to be read whole, so
/// `mdopen - < /dev/zero` grew without bound and a huge pipe went to disk in full.
const MAX_STDIN_BYTES: u64 = 16 * 1024 * 1024;

/// Read `input` to its end, refusing it as soon as it is longer than `cap`
/// bytes (at most `cap + 1` bytes are ever held). `Err` is the message for
/// stderr.
fn read_capped(input: impl std::io::Read, cap: u64) -> Result<Vec<u8>, String> {
    use std::io::Read as _;
    let mut content = Vec::new();
    input
        .take(cap + 1)
        .read_to_end(&mut content)
        .map_err(|e| format!("failed to read stdin: {e}. Pipe Markdown in with `cat notes.md | mdopen -`, or pass a file name"))?;
    if content.len() as u64 > cap {
        return Err(format!(
            "stdin is more than the {} MiB a document may be, so nothing was opened. \
             Save it to a file and split it, or open a smaller part.",
            cap / (1024 * 1024)
        ));
    }
    Ok(content)
}

/// The stderr hint for `mdopen -` when stdin is a terminal (nothing is piped),
/// or `None` when it is a pipe or file.
fn stdin_hint(stdin_is_terminal: bool) -> Option<&'static str> {
    if !stdin_is_terminal {
        return None;
    }
    Some(if cfg!(windows) {
        "reading Markdown from the terminal; type it, then press Ctrl+Z and Enter \
         to open it (Ctrl+C cancels). To open a file, pipe it: `type notes.md | mdopen -`."
    } else {
        "reading Markdown from the terminal; type it, then press Ctrl+D to open it \
         (Ctrl+C cancels). To open a file, pipe it: `cat notes.md | mdopen -`."
    })
}

/// Refuse piped content with nothing to show, so `mdopen -` never opens an
/// empty temp document (e.g. `mdopen - < /dev/null`, or a failed producer).
fn check_stdin_content(content: &[u8]) -> Result<(), String> {
    if content.iter().all(u8::is_ascii_whitespace) {
        return Err("stdin was empty, so there is nothing to open. \
                    Pipe Markdown in, e.g. `cat notes.md | mdopen -`."
            .into());
    }
    Ok(())
}

/// Write `content` to a new `mdopen-stdin-*.md` file in `dir`. The file is
/// created exclusively (never following or reusing an existing path, which in
/// a shared temp dir could be someone else's symlink), so the name gets a
/// counter suffix until it is free.
fn write_new_temp(dir: &std::path::Path, content: &[u8]) -> std::io::Result<PathBuf> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    let stem = format!("mdopen-stdin-{}-{nanos:x}", std::process::id());
    write_exclusive(dir, &stem, content)
}

/// Create `<dir>/<stem>-<n>.md` with `create_new` for the first free `n`.
fn write_exclusive(dir: &std::path::Path, stem: &str, content: &[u8]) -> std::io::Result<PathBuf> {
    use std::io::Write as _;

    let mut last_err = None;
    for n in 0..100u32 {
        let path = dir.join(format!("{stem}-{n}.md"));
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        // Piped content may be private; keep it readable by this user only.
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
        match opts.open(&path) {
            Ok(mut f) => {
                f.write_all(content)?;
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => last_err = Some(e),
            Err(e) => return Err(e),
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::other("no free temp file name")))
}

/// How an open reached the app.
#[derive(Debug, PartialEq, Eq)]
enum Opened {
    /// The running app accepted it over IPC, or the URL launcher exited 0.
    Confirmed,
    /// The URL launcher is still running at the deadline (carries a note).
    Unconfirmed(String),
}

/// An open [`open_in_app`] handed off, and a problem it still has to report.
#[derive(Debug, PartialEq, Eq)]
struct OpenOutcome {
    opened: Opened,
    /// Set when the running app refused the token (HTTP 401) and the URL
    /// scheme opened the file instead: the stale token would otherwise go
    /// unreported, and every later open would take the slower route.
    warning: Option<String>,
}

impl From<Opened> for OpenOutcome {
    fn from(opened: Opened) -> Self {
        OpenOutcome {
            opened,
            warning: None,
        }
    }
}

/// The warning for an open the URL scheme took after the running app
/// refused the token.
fn stale_token_warning() -> String {
    format!(
        "{}. The file was opened through the mdopener:// URL instead.",
        ipc::AUTH_FAILED
    )
}

/// Why [`open_in_app`] did not confirm an open.
#[derive(Debug, PartialEq, Eq)]
struct NotOpened {
    msg: String,
    /// The app was reached and may still open the file.
    maybe_later: bool,
}

impl NotOpened {
    fn no(msg: String) -> Self {
        NotOpened {
            msg,
            maybe_later: false,
        }
    }
}

/// Open `abs_path` in Ashlr MD: through the running app's IPC server first,
/// else by handing an `mdopener://open?…` URL to the OS launcher (see
/// [`launch`]), which can also cold-start the app. `Err` means it definitely
/// did not open.
fn open_in_app(
    abs_path: &str,
    mode: Option<&str>,
    deadline: Duration,
    inherit_stderr: bool,
) -> Result<OpenOutcome, NotOpened> {
    let ipc_error = match ipc::home_dir() {
        Some(home) => match ipc::open(&home, abs_path, mode) {
            Ok(()) => return Ok(Opened::Confirmed.into()),
            // The running app said no; the URL scheme would only reach it again.
            Err(ipc::Failure::Refused(reason)) => return Err(NotOpened::no(reason)),
            // Reached but failed or slow: it may still open the file, so a
            // URL-scheme retry could report a false success or open it twice.
            Err(ipc::Failure::Failed(reason)) => {
                return Err(NotOpened {
                    msg: reason,
                    maybe_later: true,
                })
            }
            Err(ipc::Failure::Unreachable(e)) => e,
        },
        None => "no home directory (HOME is not set; run `export HOME=~`)".to_string(),
    };

    let encoded = urlencoding::encode(abs_path);
    let mut url = format!("mdopener://open?path={encoded}");
    if let Some(m) = mode {
        url.push_str(&format!("&mode={m}"));
    }
    let outcome = launch::launch_url(&url, deadline, inherit_stderr);
    let warning = (ipc_error == ipc::AUTH_FAILED).then(stale_token_warning);
    let handed_off = |opened| Ok(OpenOutcome { opened, warning });
    match &outcome {
        launch::Launch::Opened { .. } => handed_off(Opened::Confirmed),
        launch::Launch::Pending { .. } => handed_off(Opened::Unconfirmed(outcome.describe())),
        // Both routes failed: say what each one hit, then what to do. Before,
        // this was `<launcher error> (<ipc error>)` with no next step.
        _ => Err(NotOpened::no(not_opened_message(
            abs_path,
            &ipc_error,
            &outcome.describe(),
        ))),
    }
}

/// Where to get Ashlr MD when it is not installed.
const RELEASES_URL: &str = "https://github.com/ashlrai/ashlr-md/releases";

/// The error for an open that neither the running app nor the URL launcher
/// took: what each one hit, then what to do. It used to say only "Start
/// Ashlr MD", which does not help when the app is not installed.
fn not_opened_message(abs_path: &str, ipc_error: &str, launch: &str) -> String {
    let start = if cfg!(target_os = "macos") {
        "run `open -a \"Ashlr MD\"`"
    } else {
        "launch it from your applications menu"
    };
    format!(
        "could not open {abs_path} in Ashlr MD. The running app: {ipc_error}. \
         The mdopener:// URL: {launch}. Start Ashlr MD ({start}), or install it from \
         {RELEASES_URL}, then run mdopen again."
    )
}

/// Claude Code `--hook` mode: parse the PostToolUse JSON from stdin and open the
/// written Markdown file. Silent + always succeeds; the hook must never disrupt
/// the agent. The `if: "Write(*.md)|Edit(*.md)"` rule should already gate this
/// to Markdown, but we re-check the extension defensively.
fn run_hook() {
    use std::io::IsTerminal as _;
    // Claude Code always pipes the payload. A terminal on stdin means a person
    // ran `--hook` by hand, and reading it would wait for EOF in silence.
    if let Some(hint) = hook_terminal_hint(std::io::stdin().is_terminal()) {
        eprintln!("mdopen: {hint}");
        return;
    }
    let Some(input) = hook_payload(std::io::stdin().lock(), MAX_HOOK_PAYLOAD_BYTES) else {
        return;
    };
    let Some(abs) = hook_target(&input) else {
        return;
    };
    // Silent either way: no stderr, never a non-zero exit (a headless box has
    // no launcher, which must not surface as a hook error in the agent).
    let _ = open_in_app(&abs.to_string_lossy(), Some("read"), HOOK_DEADLINE, false);
}

/// Most bytes `--hook` reads from stdin. A PostToolUse payload carries the
/// written file's content (as JSON, so escaped, and possibly twice, in
/// `tool_input` and `tool_response`), so this leaves room for a 16 MiB
/// document several times over. Stdin used to be read to its end however
/// long it was.
const MAX_HOOK_PAYLOAD_BYTES: u64 = 4 * MAX_STDIN_BYTES;

/// The hook payload read from `input`, or `None` (open nothing, silently)
/// when it cannot be read as UTF-8 or is longer than `cap` bytes; at most
/// `cap + 1` bytes are ever held.
fn hook_payload(input: impl std::io::Read, cap: u64) -> Option<String> {
    String::from_utf8(read_capped(input, cap).ok()?).ok()
}

/// The stderr hint for `mdopen --hook` run with a terminal on stdin (no
/// payload piped in), or `None` when stdin is a pipe or file, as it is under
/// Claude Code.
fn hook_terminal_hint(stdin_is_terminal: bool) -> Option<&'static str> {
    stdin_is_terminal.then_some(
        "--hook reads a Claude Code PostToolUse JSON payload on stdin and nothing was \
         piped in, so there is nothing to open. To open a file, run `mdopen <file.md>`.",
    )
}

/// The Markdown file a PostToolUse payload wrote, as an absolute path, or
/// `None` when there is nothing to open: unparseable JSON, another hook event,
/// a tool that does not write files, a `tool_response` that reports the
/// tool failed, no `file_path`, not Markdown, or no such file.
///
/// The installed hook is gated to `PostToolUse` on `Edit|Write`, but a hand-
/// written one may not be: wired as a `PreToolUse` hook it opened the file
/// before the tool changed it, and with a broad matcher it opened every
/// Markdown file the agent merely read (`Read` carries `file_path` too). A
/// payload naming another `hook_event_name`, or a `tool_name` outside
/// [`HOOK_WRITE_TOOLS`], now opens nothing. A payload without those fields
/// (another agent's hook) is still judged by its `file_path` alone.
///
/// `file_path` is normally absolute. A relative one is resolved against the
/// payload's `cwd` (the session's working directory), not this process's,
/// and the app is never handed a relative path it cannot resolve.
fn hook_target(input: &str) -> Option<PathBuf> {
    let v: serde_json::Value = serde_json::from_str(input).ok()?;
    if let Some(event) = v.get("hook_event_name").filter(|e| !e.is_null()) {
        if event.as_str() != Some("PostToolUse") {
            return None;
        }
    }
    if let Some(tool) = v.get("tool_name").filter(|t| !t.is_null()) {
        if !tool.as_str().is_some_and(|t| HOOK_WRITE_TOOLS.contains(&t)) {
            return None;
        }
    }
    if tool_failed(&v["tool_response"]) {
        return None;
    }
    let path = v["tool_input"]["file_path"].as_str().unwrap_or("");
    if path.is_empty() {
        return None;
    }
    let lower = path.to_ascii_lowercase();
    let is_md = [".md", ".markdown", ".mdown", ".mkd", ".mdx"]
        .iter()
        .any(|e| lower.ends_with(e));
    if !is_md {
        return None;
    }
    let mut p = PathBuf::from(path);
    if p.is_relative() {
        if let Some(cwd) = v["cwd"].as_str().filter(|c| !c.is_empty()) {
            p = PathBuf::from(cwd).join(p);
        }
    }
    // Judged again after resolving symlinks, as the app does: a written
    // `.notes.md`, or a `notes.md` linking to a dotfile or a non-Markdown
    // file, used to be handed to the app, which refuses it.
    let abs = std::fs::canonicalize(&p).ok()?;
    // Not UTF-8 once resolved: the app would get a lossy path naming no file.
    (abs.to_str().is_some() && abs.is_file() && is_markdown_document_name(&abs)).then_some(abs)
}

/// Whether a payload's `tool_response` says the tool failed: an object with
/// `success: false`, `is_error`/`isError: true` or a non-empty `error`, or
/// a Claude Code `<tool_use_error>` string. A failed `Edit` leaves the file
/// as it was (and a failed `Write` may leave an older one), so opening it
/// would show the agent's change as made when it was not. A missing or
/// unrecognized `tool_response` is not a failure.
fn tool_failed(response: &serde_json::Value) -> bool {
    match response {
        serde_json::Value::Object(o) => {
            let set = |k: &str| match o.get(k) {
                None | Some(serde_json::Value::Null) | Some(serde_json::Value::Bool(false)) => {
                    false
                }
                Some(serde_json::Value::String(s)) => !s.trim().is_empty(),
                Some(_) => true,
            };
            o.get("success") == Some(&serde_json::Value::Bool(false))
                || o.get("is_error") == Some(&serde_json::Value::Bool(true))
                || o.get("isError") == Some(&serde_json::Value::Bool(true))
                || set("error")
        }
        serde_json::Value::String(s) => s.trim_start().starts_with("<tool_use_error>"),
        _ => false,
    }
}

/// The Claude Code tools whose PostToolUse payload names a file they wrote.
const HOOK_WRITE_TOOLS: [&str; 3] = ["Write", "Edit", "MultiEdit"];

const HELP: &str = "mdopen: open Markdown files in Ashlr MD

USAGE:
    mdopen [FLAGS] <file.md>
    mdopen -                   read from stdin
    mdopen [FLAGS] -- <file>   `--` ends flags (e.g. mdopen -- -notes.md;
                               mdopen -- - opens a file named -)

FLAGS:
    --edit, -e                 open in edit mode
    --read, -r                 open in read mode (default; not with --edit)
    --hook                     Claude Code PostToolUse hook (reads JSON on stdin)
    --help, -h                 print this help (wins over every other flag)
    --version, -V              print the version

EXAMPLES:
    mdopen README.md
    mdopen --edit notes/todo.md
    echo '# Hello' | mdopen -

The tool resolves the file path to absolute (a leading `~/` is the home
folder, even quoted, unless a file is there by that name) and asks the
running Ashlr MD app to open it (over its loopback IPC channel). If the app
is not running it opens mdopener://open?path=<encoded-path>, which launches
it.

EXIT STATUS:
    0  the running app accepted the file, or the URL was handed to the OS
       launcher (if the launcher is still running after 10s, a note is
       printed and the open is not confirmed)
    1  bad usage (including --edit with --read or an empty path), a missing
       or unresolvable path, a directory, not a file or not a Markdown
       document (.md, .markdown, .mdown, .mkd, .mdx; no dotfiles), an
       argument (or the path it resolves to) that is not valid UTF-8, `-`
       with empty stdin or more than 16 MiB of it, or the app is not running
       and the launcher failed or is missing (no desktop session); a message
       on stderr says which. A `-` temp file is removed in that case. Also 1, without trying the URL
       scheme, when the running app refused the file (its reason on stderr)
       or was reached but failed: it answered with a server error, the
       connection broke, or it did not answer within 6s (the app may still
       open the file, so a `-` temp file is kept). With no arguments at all,
       this help is printed on stderr. Also 1 when --help or --version
       cannot write to stdout (a reader that closed early, as with
       `| head -1`, is not an error).
    --hook exits 0 and prints nothing (run with a terminal on stdin, it
       prints a hint on stderr instead of waiting for a payload); any other
       argument with it is bad usage (exit 1), as the payload comes on
       stdin. It opens only the Markdown file a PostToolUse payload of
       Write, Edit or MultiEdit names; another hook event or tool, or a
       tool_response that reports the tool failed, opens nothing.
";

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    /// A fresh scratch directory under the system temp dir, removed on drop.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("mdopen-main-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }

        fn file(&self, rel: &str) -> PathBuf {
            let p = self.0.join(rel);
            std::fs::write(&p, "# hi\n").unwrap();
            p
        }
    }

    /// A panic is said in one line carrying its own message, without the
    /// "thread 'main' panicked at …, src/…:LINE" location: the crash text
    /// named internals, not a next step.
    #[test]
    fn a_panic_reports_its_message_not_the_location() {
        let payload = std::panic::catch_unwind(|| panic!("a plain panic")).unwrap_err();
        assert_eq!(panic_text(&*payload), "a plain panic");
        let payload = std::panic::catch_unwind(|| panic!("{}", 42)).unwrap_err();
        assert_eq!(panic_text(&*payload), "42");
        let payload = std::panic::catch_unwind(|| std::panic::panic_any(7)).unwrap_err();
        assert_eq!(panic_text(&*payload), "panic");
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// `--hook` read stdin to its end however long it was. Past the cap it
    /// stops reading and opens nothing (still silently, exit 0).
    /// `mdopen --hook extra.md` ignored `extra.md` in silence; anything
    /// besides `--hook` is now a usage error naming it.
    #[test]
    fn hook_with_other_arguments_is_a_usage_error() {
        for ok in [&["--hook"][..], &["--hook", "--hook"], &["--hook", "--"]] {
            assert_eq!(hook_extra_args(&args(ok)), None, "{ok:?}");
        }
        for (argv, named) in [
            (&["--hook", "extra.md"][..], "\"extra.md\""),
            (&["notes.md", "--hook"], "\"notes.md\""),
            (&["--hook", "--edit"], "\"--edit\""),
            (&["--hook", "--version"], "\"--version\""),
            (&["--hook", "-"], "\"-\""),
            (&["--hook", "--", "a.md"], "\"--\" \"a.md\""),
            (&["--hook", "a.md", "b.md"], "\"a.md\" \"b.md\""),
        ] {
            let msg = hook_extra_args(&args(argv)).unwrap_or_else(|| panic!("{argv:?}"));
            assert!(
                msg.starts_with(&format!("--hook takes no other arguments, got {named}:")),
                "{argv:?}: {msg}"
            );
            assert!(msg.contains("`mdopen --hook`"), "{msg}");
        }
    }

    #[test]
    fn hook_payload_is_read_up_to_its_cap() {
        let payload = r#"{"tool_input":{"file_path":"/x.md"}}"#;
        assert_eq!(
            hook_payload(payload.as_bytes(), 1024).as_deref(),
            Some(payload)
        );
        assert_eq!(
            hook_payload(payload.as_bytes(), payload.len() as u64).as_deref(),
            Some(payload)
        );
        // A payload past the cap is not read (an endless producer is cut
        // off there).
        let long = format!("{payload}{}", " ".repeat(1024));
        assert_eq!(hook_payload(long.as_bytes(), 1024), None);
        assert_eq!(
            hook_payload(std::io::Read::take(std::io::repeat(b' '), 1 << 20), 1024),
            None
        );
        assert_eq!(hook_payload(&b"\xff\xfe"[..], 1024), None, "not UTF-8");
    }

    #[test]
    fn version_flag_is_version_and_matches_the_crate() {
        assert_eq!(parse_args(&args(&["--version"])), Ok(Cli::Version));
        assert_eq!(parse_args(&args(&["-V"])), Ok(Cli::Version));
        // After `--` it is a file name, not a flag.
        assert!(matches!(
            parse_args(&args(&["--", "--version"])),
            Ok(Cli::Open { .. })
        ));
        assert_eq!(
            version_line(),
            format!("mdopen {}", env!("CARGO_PKG_VERSION"))
        );
        assert!(HELP.contains("--version"));
    }

    #[test]
    fn flags_without_a_file_say_how_to_pass_one() {
        let err = parse_args(&args(&["--edit"])).unwrap_err();
        assert!(
            err.starts_with("no file specified") && err.contains("`mdopen notes.md`"),
            "{err}"
        );
    }

    #[test]
    fn help_and_no_args_are_help() {
        assert_eq!(parse_args(&[]), Ok(Cli::Usage));
        assert_eq!(parse_args(&args(&["--help"])), Ok(Cli::Help));
        assert_eq!(parse_args(&args(&["x.md", "-h"])), Ok(Cli::Help));
        assert!(HELP.contains("--hook"));
    }

    /// The exit-status text names a missing file, the commonest exit 1,
    /// which "unresolvable path" alone did not say.
    /// A file the running app refuses, and a connection that breaks, end in
    /// exit 1 with no URL-scheme retry; the help used to name only a server
    /// error and a timeout, while docs/AGENTS.md named all four.
    #[test]
    fn help_exit_status_names_a_refused_file_and_a_broken_connection() {
        let status = HELP.split("EXIT STATUS:").nth(1).unwrap();
        let flat = status.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(
            flat.contains("without trying the URL scheme, when the running app refused the file"),
            "{flat}"
        );
        assert!(flat.contains("the connection broke"), "{flat}");
    }

    #[test]
    fn help_exit_status_names_a_missing_path() {
        let status = HELP.split("EXIT STATUS:").nth(1).unwrap();
        let flat = status.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(flat.contains("a missing or unresolvable path"), "{flat}");
    }

    #[test]
    fn one_file_with_mode() {
        assert_eq!(
            parse_args(&args(&["-e", "a b é.md"])),
            Ok(Cli::Open {
                mode: Some("edit"),
                target: Target::File("a b é.md".into())
            })
        );
        assert_eq!(
            parse_args(&args(&["-"])),
            Ok(Cli::Open {
                mode: None,
                target: Target::Stdin
            })
        );
    }

    #[test]
    fn usage_errors() {
        assert!(parse_args(&args(&["--edit"]))
            .unwrap_err()
            .contains("no file"));
        assert_eq!(
            parse_args(&args(&["--bogus", "a.md"])).unwrap_err(),
            "unknown flag: --bogus"
        );
        // A near miss names the flag it was meant to be.
        for (typo, meant) in [
            ("--hok", "--hook"),
            ("-hook", "--hook"),
            ("--Edit", "--edit"),
            ("-edit", "--edit"),
            ("--raed", "--read"),
            ("--verison", "--version"),
            ("--hepl", "--help"),
            ("--edit=yes", "--edit"),
            ("--read=true", "--read"),
            ("--hok=1", "--hook"),
        ] {
            assert_eq!(
                parse_args(&args(&[typo, "a.md"])).unwrap_err(),
                format!("unknown flag: {typo} (did you mean {meant}?)")
            );
        }
        // A file name starting with `-` is told about `--`.
        assert_eq!(
            parse_args(&args(&["-notes.md"])).unwrap_err(),
            "unknown flag: -notes.md (to open a file whose name starts with `-`, \
             run mdopen -- -notes.md)"
        );
        // A second file is an error, not silently dropped.
        assert!(parse_args(&args(&["a.md", "b.md"]))
            .unwrap_err()
            .contains("expected one file, got 2"));
    }

    #[test]
    fn edit_and_read_together_are_a_usage_error() {
        for pair in [
            ["-e", "-r"],
            ["--edit", "--read"],
            ["--read", "--edit"],
            ["-r", "-e"],
        ] {
            let err = parse_args(&args(&[pair[0], pair[1], "a.md"])).unwrap_err();
            assert!(
                err.contains("--edit and --read conflict"),
                "{pair:?}: {err}"
            );
        }
        // Repeating the same mode is not a conflict.
        assert_eq!(
            parse_args(&args(&["-e", "--edit", "a.md"])),
            Ok(Cli::Open {
                mode: Some("edit"),
                target: Target::File("a.md".into())
            })
        );
        // After `--`, `-r` is a file name, not a second mode.
        assert!(parse_args(&args(&["-e", "--", "-r"])).is_ok());
    }

    #[test]
    fn double_dash_ends_flags() {
        assert_eq!(
            parse_args(&args(&["--", "-notes.md"])),
            Ok(Cli::Open {
                mode: None,
                target: Target::File("-notes.md".into())
            })
        );
        // Flags before `--` still apply; nothing after it is a flag.
        assert_eq!(
            parse_args(&args(&["-e", "--", "--help"])),
            Ok(Cli::Open {
                mode: Some("edit"),
                target: Target::File("--help".into())
            })
        );
        assert!(parse_args(&args(&["--"])).unwrap_err().contains("no file"));
        assert!(parse_args(&args(&["--", "a.md", "-b.md"]))
            .unwrap_err()
            .contains("expected one file, got 2"));
        assert!(!is_hook(&args(&["--", "--hook"])));
        assert!(is_hook(&args(&["--hook"])));
    }

    /// `mdopen -- -` read stdin: after `--`, `-` is a file named `-`, while
    /// a `-` before any `--` still reads stdin.
    #[test]
    fn a_dash_after_double_dash_is_a_file_named_dash() {
        assert_eq!(
            parse_args(&args(&["--", "-"])),
            Ok(Cli::Open {
                mode: None,
                target: Target::File("-".into())
            })
        );
        assert_eq!(
            parse_args(&args(&["-e", "--", "-"])),
            Ok(Cli::Open {
                mode: Some("edit"),
                target: Target::File("-".into())
            })
        );
        assert_eq!(
            parse_args(&args(&["-e", "-"])),
            Ok(Cli::Open {
                mode: Some("edit"),
                target: Target::Stdin
            })
        );
        assert!(parse_args(&args(&["-", "--", "-"]))
            .unwrap_err()
            .contains("expected one file, got 2"));
    }

    /// `--hook` used to win over `--help`, so `mdopen --hook --help` waited
    /// on stdin in silence. The help wins, before or after `--hook`, but a
    /// `--help` after `--` is a file name.
    #[test]
    fn help_wins_over_hook() {
        for argv in [
            &["--hook", "--help"][..],
            &["--help", "--hook"],
            &["--hook", "-h"],
        ] {
            assert!(wants_help(&args(argv)), "{argv:?}");
        }
        assert!(!wants_help(&args(&["--hook"])));
        assert!(!wants_help(&args(&["--hook", "--", "--help"])));
    }

    /// `mdopen "$FILE"` with an empty or blank variable is a usage error
    /// that says the path is empty, not a file system error about "".
    #[test]
    fn an_empty_or_blank_path_is_a_usage_error() {
        for argv in [&[""][..], &["  "], &["--edit", ""], &["--", " \t"]] {
            assert_eq!(
                parse_args(&args(argv)).unwrap_err(),
                "the file path is empty (an unset shell variable?); pass the Markdown file to open, e.g. `mdopen notes.md`",
                "{argv:?}"
            );
        }
        // A name with spaces around it is still a name.
        assert!(matches!(
            parse_args(&args(&[" a.md"])),
            Ok(Cli::Open { .. })
        ));
    }

    #[test]
    fn resolve_file_rejects_directories_and_missing_paths() {
        let s = Scratch::new("resolve");
        let f = s.file("a file é.md");
        assert_eq!(
            resolve_file(f.to_str().unwrap()).unwrap(),
            std::fs::canonicalize(&f).unwrap()
        );
        let folder = s.0.join("notes $HOME");
        std::fs::create_dir(&folder).unwrap();
        assert_eq!(
            resolve_file(folder.to_str().unwrap()).unwrap_err(),
            format!(
                "{:?} is a directory. Open a Markdown file inside it, for example by running `mdopen notes.md` from that directory.",
                folder.to_str().unwrap()
            )
        );
        // A directory named like a document is still a directory.
        let dir_md = s.0.join("folder.md");
        std::fs::create_dir_all(&dir_md).unwrap();
        assert!(resolve_file(dir_md.to_str().unwrap())
            .unwrap_err()
            .contains("is a directory"));
        let missing = s.0.join("nope.md");
        let err = resolve_file(missing.to_str().unwrap()).unwrap_err();
        assert!(err.ends_with("does not exist"), "{err}");
        assert!(!err.contains("os error"), "{err}");
    }

    #[test]
    fn a_missing_relative_path_names_where_mdopen_looked() {
        let name = format!("mdopen-missing-{}.md", std::process::id());
        let abs = std::env::current_dir().unwrap().join(&name);
        assert!(!abs.exists());
        let err = resolve_file(&name).unwrap_err();
        assert_eq!(
            err,
            format!("{name:?} does not exist (looked for {})", abs.display())
        );
    }

    /// `mdopen "~/notes.md"` (a quoted or scripted path the shell did not
    /// expand) looked for a folder named `~` in the working directory.
    #[test]
    fn a_leading_tilde_is_the_home_directory() {
        let home = Path::new("/home/me");
        assert_eq!(
            home_relative("~/notes/a.md", Some(home)),
            Some(home.join("notes/a.md"))
        );
        assert_eq!(home_relative("~", Some(home)), Some(home.to_path_buf()));
        for kept in ["~user/a.md", "a/~/b.md", "notes.md", "/abs/a.md", "~a.md"] {
            assert_eq!(home_relative(kept, Some(home)), None, "{kept}");
        }
        assert_eq!(home_relative("~/a.md", None), None);
        // Through resolve_file, with a scratch folder as the home.
        let s = Scratch::new("tilde");
        let file = s.file("plan.md");
        assert_eq!(
            resolve_file_in("~/plan.md", Some(&s.0)),
            Ok(std::fs::canonicalize(&file).unwrap())
        );
        let err = resolve_file_in("~/nope.md", Some(&s.0)).unwrap_err();
        assert_eq!(
            err,
            format!(
                "\"~/nope.md\" does not exist (looked for {})",
                s.0.join("nope.md").display()
            )
        );
    }

    #[test]
    fn resolve_file_refuses_what_the_app_will_not_open() {
        // The app opens only Markdown documents that are not dotfiles; handing
        // it anything else used to exit 0 with nothing opened.
        let s = Scratch::new("markdown-only");
        for name in ["notes.txt", "Makefile", ".env"] {
            let f = s.file(name);
            let err = resolve_file(f.to_str().unwrap()).unwrap_err();
            assert!(err.contains("not a Markdown document"), "{name}: {err}");
        }
        // A Markdown dotfile is refused for its leading dot, not called "not
        // a Markdown document".
        let err = resolve_file(s.file(".env.md").to_str().unwrap()).unwrap_err();
        assert!(err.contains("is a dotfile"), "{err}");
        assert!(err.contains("Rename it without the leading dot"), "{err}");
        assert!(!err.contains("not a Markdown document"), "{err}");
        assert!(resolve_file(s.file("Plan.MD").to_str().unwrap()).is_ok());
        #[cfg(unix)]
        {
            let secret = s.file("secret.txt");
            let link = s.0.join("link.md");
            std::os::unix::fs::symlink(&secret, &link).unwrap();
            let err = resolve_file(link.to_str().unwrap()).unwrap_err();
            assert!(err.contains("not a Markdown document"), "{err}");
            // The error names the file the link points at, not only the
            // link's own Markdown name.
            let target = std::fs::canonicalize(&secret).unwrap();
            assert!(
                err.contains(&format!("links to {}, which is not", target.display())),
                "{err}"
            );
        }
        // A name that is itself not a document does not claim a link.
        let err = resolve_file(s.file("notes.txt").to_str().unwrap()).unwrap_err();
        assert!(!err.contains("links to"), "{err}");
    }

    /// A link into a folder whose name is not UTF-8 was resolved and handed
    /// to the app by the lossy spelling of its target (`bad\u{FFFD}dir/x.md`),
    /// a path that names no file. It is refused, saying why, and the hook
    /// opens nothing. (Linux: macOS refuses such names.)
    #[cfg(target_os = "linux")]
    #[test]
    fn a_path_that_resolves_to_a_non_utf8_name_is_refused() {
        use std::os::unix::ffi::OsStrExt as _;
        let s = Scratch::new("non-utf8");
        let bad = s.0.join(std::ffi::OsStr::from_bytes(b"bad\xffdir"));
        std::fs::create_dir_all(&bad).unwrap();
        std::fs::write(bad.join("x.md"), "# x").unwrap();
        let link = s.0.join("link.md");
        std::os::unix::fs::symlink(bad.join("x.md"), &link).unwrap();
        let err = resolve_file(link.to_str().unwrap()).unwrap_err();
        assert!(err.contains("which is not valid UTF-8"), "{err}");
        assert_eq!(hook_target(&payload(&s.0, "link.md")), None);
    }

    #[test]
    fn hook_mode_with_a_terminal_on_stdin_gets_a_hint() {
        let hint = hook_terminal_hint(true).expect("a terminal needs a hint");
        assert!(hint.contains("mdopen <file.md>"), "{hint}");
        assert_eq!(hook_terminal_hint(false), None);
    }

    #[test]
    fn a_terminal_on_stdin_gets_a_hint_and_a_pipe_does_not() {
        let hint = stdin_hint(true).expect("a terminal on stdin needs a hint");
        assert!(hint.contains("Ctrl+"), "hint: {hint}");
        assert!(hint.contains("mdopen -"), "hint: {hint}");
        assert_eq!(stdin_hint(false), None);
    }

    #[test]
    fn stdin_past_the_document_limit_is_refused() {
        // `mdopen -` read stdin whole, however much was piped in.
        assert_eq!(MAX_STDIN_BYTES, 16 * 1024 * 1024);
        let at_cap = vec![b'#'; 64];
        assert_eq!(read_capped(&at_cap[..], 64).unwrap(), at_cap);
        let err = read_capped(&[b'x'; 65][..], 64).unwrap_err();
        assert!(err.contains("nothing was opened"), "{err}");
        // The real limit, against an endless stream: refused, not read forever.
        let err = read_capped(std::io::repeat(b'x'), MAX_STDIN_BYTES).unwrap_err();
        assert!(err.contains("more than the 16 MiB"), "{err}");
    }

    #[test]
    fn stdin_temp_files_are_new_and_never_reuse_a_path() {
        let s = Scratch::new("temp");
        let a = write_new_temp(&s.0, b"# one").unwrap();
        let b = write_new_temp(&s.0, b"# two").unwrap();
        assert_ne!(a, b);
        assert_eq!(std::fs::read(&a).unwrap(), b"# one");
        assert_eq!(std::fs::read(&b).unwrap(), b"# two");
        assert!(a.file_name().unwrap().to_str().unwrap().ends_with(".md"));
    }

    #[cfg(unix)]
    #[test]
    fn stdin_temp_never_writes_through_a_planted_symlink() {
        let s = Scratch::new("symlink");
        let victim = s.file("victim.md");
        let planted = s.0.join("mdopen-stdin-x-0.md");
        std::os::unix::fs::symlink(&victim, &planted).unwrap();
        let written = write_exclusive(&s.0, "mdopen-stdin-x", b"payload").unwrap();
        assert_eq!(written, s.0.join("mdopen-stdin-x-1.md"));
        assert_eq!(std::fs::read_to_string(&victim).unwrap(), "# hi\n");
        assert_eq!(std::fs::read(&written).unwrap(), b"payload");
        use std::os::unix::fs::PermissionsExt as _;
        let mode = std::fs::metadata(&written).unwrap().permissions().mode();
        assert_eq!(mode & 0o077, 0, "temp file must be private, mode {mode:o}");
    }

    fn payload(cwd: &Path, file_path: &str) -> String {
        serde_json::json!({
            "session_id": "s",
            "hook_event_name": "PostToolUse",
            "cwd": cwd,
            "tool_name": "Write",
            "tool_input": { "file_path": file_path, "content": "# hi" },
            "tool_response": { "success": true }
        })
        .to_string()
    }

    #[test]
    fn hook_target_opens_absolute_markdown() {
        let s = Scratch::new("hook-abs");
        let f = s.file("a file é.md");
        assert_eq!(
            hook_target(&payload(Path::new("/"), f.to_str().unwrap())),
            Some(std::fs::canonicalize(&f).unwrap())
        );
    }

    #[test]
    fn hook_target_resolves_relative_paths_against_payload_cwd() {
        let s = Scratch::new("hook-rel");
        let f = s.file("PLAN.md");
        assert_eq!(
            hook_target(&payload(&s.0, "PLAN.md")),
            Some(std::fs::canonicalize(&f).unwrap())
        );
    }

    #[test]
    fn hook_target_ignores_non_markdown_missing_and_malformed() {
        let s = Scratch::new("hook-skip");
        let txt = s.0.join("a.txt");
        std::fs::write(&txt, "x").unwrap();
        assert_eq!(hook_target(&payload(&s.0, txt.to_str().unwrap())), None);
        assert_eq!(hook_target(&payload(&s.0, "missing.md")), None);
        assert_eq!(hook_target(&payload(&s.0, "")), None);
        assert_eq!(hook_target("not json"), None);
        assert_eq!(hook_target(""), None);
        assert_eq!(hook_target("[1,2]"), None);
        assert_eq!(hook_target(r#"{"tool_input":{"file_path":7}}"#), None);
    }

    /// A hand-wired hook may fire on other events or tools: a `PreToolUse`
    /// payload, or a `Read` of a Markdown file, used to open the file.
    #[test]
    fn hook_target_opens_only_what_a_write_tool_wrote_after_the_fact() {
        let s = Scratch::new("hook-event");
        let f = s.file("PLAN.md");
        let with = |event: serde_json::Value, tool: serde_json::Value| {
            let mut v: serde_json::Value = serde_json::from_str(&payload(&s.0, "PLAN.md")).unwrap();
            v["hook_event_name"] = event;
            v["tool_name"] = tool;
            hook_target(&v.to_string())
        };
        let canon = std::fs::canonicalize(&f).unwrap();
        for tool in HOOK_WRITE_TOOLS {
            assert_eq!(
                with("PostToolUse".into(), tool.into()),
                Some(canon.clone()),
                "{tool}"
            );
        }
        for event in ["PreToolUse", "UserPromptSubmit", "Stop", "posttooluse", ""] {
            assert_eq!(with(event.into(), "Write".into()), None, "{event}");
        }
        assert_eq!(with(7.into(), "Write".into()), None);
        for tool in ["Read", "Glob", "Bash", "NotebookEdit", "write", ""] {
            assert_eq!(with("PostToolUse".into(), tool.into()), None, "{tool}");
        }
        assert_eq!(
            with("PostToolUse".into(), serde_json::json!(["Write"])),
            None
        );
        // A payload without the fields (another agent's hook) is judged by
        // its `file_path` alone, as before.
        let bare = serde_json::json!({ "tool_input": { "file_path": f } }).to_string();
        assert_eq!(hook_target(&bare), Some(canon.clone()));
        assert_eq!(
            with(serde_json::Value::Null, serde_json::Value::Null),
            Some(canon)
        );
    }

    /// A payload whose `tool_response` reports the write failed used to
    /// open the file anyway, showing an unchanged file as the agent's edit.
    #[test]
    fn hook_target_opens_nothing_when_the_tool_failed() {
        let s = Scratch::new("hook-failed");
        let f = s.file("PLAN.md");
        let with = |response: serde_json::Value| {
            let mut v: serde_json::Value = serde_json::from_str(&payload(&s.0, "PLAN.md")).unwrap();
            v["tool_response"] = response;
            hook_target(&v.to_string())
        };
        use serde_json::json;
        for failed in [
            json!({ "success": false }),
            json!({ "is_error": true }),
            json!({ "isError": true }),
            json!({ "error": "String to replace not found in file." }),
            json!({ "error": { "message": "denied" } }),
            json!({ "success": true, "error": "partial" }),
            json!("<tool_use_error>File has not been read yet.</tool_use_error>"),
        ] {
            assert_eq!(with(failed.clone()), None, "{failed}");
        }
        let canon = std::fs::canonicalize(&f).unwrap();
        for ok in [
            json!({ "success": true }),
            json!({ "type": "create", "filePath": f, "content": "# hi" }),
            json!({ "error": null, "is_error": false }),
            json!({ "error": "" }),
            json!("File created successfully"),
            serde_json::Value::Null,
        ] {
            assert_eq!(with(ok.clone()), Some(canon.clone()), "{ok}");
        }
    }

    #[test]
    fn hook_target_skips_dotfiles_after_resolving_links() {
        let s = Scratch::new("hook-dot");
        let dot = s.file(".notes.md");
        assert_eq!(hook_target(&payload(&s.0, dot.to_str().unwrap())), None);
        assert_eq!(hook_target(&payload(&s.0, ".notes.md")), None);
        #[cfg(unix)]
        {
            let env = s.0.join(".env");
            std::fs::write(&env, "KEY=x").unwrap();
            let txt = s.0.join("secrets.txt");
            std::fs::write(&txt, "x").unwrap();
            for (link, target) in [("to-env.md", &env), ("to-txt.md", &txt)] {
                std::os::unix::fs::symlink(target, s.0.join(link)).unwrap();
                assert_eq!(hook_target(&payload(&s.0, link)), None, "{link}");
            }
            // A link to a Markdown document still opens it.
            let real = s.file("real.md");
            std::os::unix::fs::symlink(&real, s.0.join("alias.md")).unwrap();
            assert_eq!(
                hook_target(&payload(&s.0, "alias.md")),
                Some(std::fs::canonicalize(&real).unwrap())
            );
        }
    }

    /// An open neither route took used to end "Start Ashlr MD, then run
    /// mdopen again", no help when the app is not installed.
    #[test]
    fn a_failed_open_says_where_to_get_the_app() {
        let failed = launch::Launch::Failed {
            launcher: "xdg-open".into(),
            code: Some(4),
        };
        let msg = not_opened_message(
            "/notes/a.md",
            "Ashlr MD is not running (no ~/.mdopener/ipc-port)",
            &failed.describe(),
        );
        assert!(msg.contains("could not open /notes/a.md"), "{msg}");
        assert!(msg.contains("may not be installed"), "{msg}");
        assert!(
            msg.contains("install it from https://github.com/ashlrai/ashlr-md/releases"),
            "{msg}"
        );
        assert!(msg.ends_with("then run mdopen again."), "{msg}");
        assert!(!msg.contains('?'), "{msg}");
        let start = if cfg!(target_os = "macos") {
            "`open -a \"Ashlr MD\"`"
        } else {
            "applications menu"
        };
        assert!(msg.contains(start), "{msg}");
    }

    /// Every user-facing error names what to run next, not only what broke.
    #[test]
    fn errors_say_the_command_that_fixes_them() {
        let many = parse_args(&args(&["a.md", "b.md"])).unwrap_err();
        assert!(many.contains("for f in a.md b.md; do mdopen"), "{many}");

        let s = Scratch::new("fix");
        let dir = resolve_file(s.0.to_str().unwrap()).unwrap_err();
        assert!(
            dir.contains("`mdopen notes.md` from that directory"),
            "{dir}"
        );

        let err = read_capped(FailingReader, 10).unwrap_err();
        assert!(err.contains("cat notes.md | mdopen -"), "{err}");

        // No `Debug` stack or backtrace text leaks into any of them.
        for m in [&many, &dir, &err] {
            assert!(
                !m.contains("RUST_BACKTRACE") && !m.contains("panicked"),
                "{m}"
            );
        }
    }

    struct FailingReader;
    impl std::io::Read for FailingReader {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::Error::other("boom"))
        }
    }
}
