//! Deep-link handler for the `mdopener://` custom URL scheme.
//!
//! Supported URLs:
//!   mdopener://open?path=<percent-encoded absolute path>[&mode=read|edit]
//!   mdopener://export?path=<percent-encoded absolute path>[&format=pdf|docx|html|epub][&mode=read]
//!
//! Other parameters are ignored by both, and the first of a repeated one
//! counts.
//!
//! The handler is called both on cold-start (app launched by the link) and
//! warm (app already running) — tauri-plugin-deep-link surfaces both via the
//! same `on_open_url` callback registered in `setup`.
//!
//! For `open`:  reuses the existing PendingFiles + `file-opened` event flow
//!              (PendingFiles only until the window listens for the event).
//!              A `mode` is kept in [`LinkViewModes`] until the window has
//!              opened the file and takes it ([`take_link_view_mode`]), so it
//!              applies on a cold start too.
//!
//! For `export`: queues the file for opening (as `open` does) and keeps the
//!               format in [`LinkExports`] until the window has opened the
//!               file and takes it ([`take_link_export`]), then opens the
//!               export dialog with that format selected. `format` defaults
//!               to `pdf`; any other value than the four is refused. The file
//!               is switched to Read view, which exporting needs, so `mode`
//!               may only be `read`.
//!
//! A link that cannot be followed (unknown command, no `path`, not a Markdown
//! document, file gone, unknown `mode` or `format`) is refused, and the window
//! says why and what to change ([`LinkRefusals`]). It used to be logged to
//! stderr only, so following such a link did nothing at all.

use crate::PendingFiles;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt as _;

/// Register the deep-link `on_open_url` handler.  Call this inside `.setup()`.
pub fn setup(app: &AppHandle) {
    register_appimage_scheme(app);

    let handle = app.clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            handle_url(&handle, url.as_str());
        }
    });

    // Handle any URLs that arrived before the handler was registered
    // (cold-start on some platforms).
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        for url in urls {
            handle_url(app, url.as_str());
        }
    }
}

/// An AppImage has no installer, so nothing registers `mdopener://` with the
/// desktop. When running as one (the AppImage runtime sets `$APPIMAGE`), write
/// the user-level `x-scheme-handler/mdopener` entry pointing at the AppImage.
/// .deb/.rpm installs register through their packaged desktop file and are
/// left alone; Windows installers (NSIS/MSI) register the scheme themselves.
fn register_appimage_scheme(app: &AppHandle) {
    #[cfg(target_os = "linux")]
    if app.env().appimage.is_some() {
        if let Err(e) = app.deep_link().register_all() {
            eprintln!("[deep_link] AppImage scheme registration failed: {e}");
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = app;
}

/// What a `mdopener://` link asks the window to do.
#[derive(Debug, PartialEq)]
enum Link {
    Open {
        path: String,
        mode: Option<&'static str>,
        heading: Option<String>,
    },
    Export {
        path: String,
        format: &'static str,
    },
}

/// Follow a single `mdopener://` URL, or tell the window why not.
fn handle_url(app: &AppHandle, url: &str) {
    match parse_link(url) {
        None => {}
        Some(Err(why)) => refuse(app, why),
        Some(Ok(Link::Open {
            path,
            mode,
            heading,
        })) => {
            // A link without `mode` keeps the view, even after an earlier
            // link for the same file asked for one.
            app.state::<LinkViewModes>().0.set(&path, mode);
            // Likewise a link without `heading` drops one an earlier link left.
            {
                let state = app.state::<LinkHeadings>();
                let mut map = state.0.lock().unwrap_or_else(|e| e.into_inner());
                match heading {
                    Some(h) => map.insert(path.clone(), h),
                    None => map.remove(&path),
                };
            }
            open_path(app, path);
        }
        // The file opens as for `open`, with its format kept in
        // [`LinkExports`], so the window opens the export dialog once the
        // file has loaded, also when the link starts the app. Read view is
        // what exporting needs ([`link_export_mode`]).
        Some(Ok(Link::Export { path, format })) => {
            app.state::<LinkViewModes>().0.set(&path, Some("read"));
            app.state::<LinkExports>().0.set(&path, Some(format));
            open_path(app, path);
        }
    }
}

/// `url` as the [`Link`] it asks for: `None` when it is not a `mdopener://`
/// URL, and `Err` with the words the window shows when it is one that cannot
/// be followed.
///
///   mdopener://open?path=<enc>[&mode=read|edit][&heading=<slug>]
///   mdopener://export?path=<enc>[&format=pdf|docx|html|epub][&mode=read]
fn parse_link(url: &str) -> Option<Result<Link, String>> {
    let without_scheme = url.strip_prefix("mdopener://")?;

    // Split "host/path?query": the host is the command name.
    let (command, query) = without_scheme
        .split_once('?')
        .map(|(c, q)| (c.trim_end_matches('/'), q))
        .unwrap_or((without_scheme.trim_end_matches('/'), ""));

    Some(match command {
        "open" => link_target(query).and_then(|path| {
            Ok(Link::Open {
                path,
                mode: link_mode(query)?,
                heading: link_heading(query),
            })
        }),
        "export" => link_target(query).and_then(|path| {
            let format = link_format(query)?;
            link_export_mode(query)?;
            Ok(Link::Export { path, format })
        }),
        other => Err(format!(
            "Link not opened: \"mdopener://{}\" is not a link Ashlr MD knows. Use \
             mdopener://open?path=<file> or mdopener://export?path=<file>.",
            shown(other)
        )),
    })
}

/// `value` as a refusal quotes it: control characters as spaces, and of a
/// long one only the end (a path's file name), so the message stays readable.
/// Any page can launch a link, so the value is whatever that page chose.
fn shown(value: &str) -> String {
    const MAX_CHARS: usize = 120;
    let clean: String = value
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let len = clean.chars().count();
    if len <= MAX_CHARS {
        return clean;
    }
    let tail: String = clean.chars().skip(len - MAX_CHARS).collect();
    format!("\u{2026}{tail}")
}

/// The file a `mdopener://open` or `mdopener://export` link may open: its
/// percent-decoded `path`, resolved, when that is an existing Markdown
/// document that is not a dotfile (the rule `/open` applies to agents,
/// [`crate::ipc::checked_agent_document`]). Any web page or program can
/// launch a `mdopener://` link, and the scheme used to open whatever it named
/// (`~/.ssh/id_rsa`, `~/.bashrc`): the window then showed it, `/content`
/// handed it to agents, and a save wrote over it. Errors say why, to the
/// person who followed the link.
fn link_target(query: &str) -> Result<String, String> {
    use crate::ipc::PathRefusal;

    let params = parse_query(query);
    let raw_path = params
        .iter()
        .find(|(k, _)| k == "path")
        .map(|(_, v)| v.as_str())
        .ok_or(
            "Link not opened: it names no file. Add path=<the file's absolute path, \
             percent-encoded>, as in mdopener://open?path=%2FUsers%2Fme%2Fnotes.md.",
        )?;
    crate::ipc::checked_agent_document(&percent_decode(raw_path))
        .map(|d| d.path)
        .map_err(|refusal| match refusal {
            PathRefusal::NotMarkdown(abs) => format!(
                "Link not opened: \"{}\" is not a Markdown document. A link can open only \
                 a .md, .markdown, .mdown, .mkd or .mdx file whose name does not start \
                 with a dot. Point the link at one.",
                shown(&abs)
            ),
            PathRefusal::Missing(abs) => format!(
                "Link not opened: \"{}\" is not there (moved, renamed or deleted). Fix \
                 the link's path, or find the file with File > Open.",
                shown(&abs)
            ),
        })
}

/// Why each refused `mdopener://` link was not followed, until the window
/// takes and shows them ([`take_link_refusals`]). A refusal waits here
/// because the window may not be listening yet (a link that starts the app),
/// as a path waits in [`PendingFiles`].
#[derive(Default)]
pub struct LinkRefusals(Mutex<Vec<String>>);

impl LinkRefusals {
    /// The most refusals kept for a window that has not taken any: as many
    /// as it shows at once. Any page can launch links without end.
    const MAX: usize = 4;

    /// Keep `why` for the window, unless it is already waiting or
    /// [`Self::MAX`] are.
    fn push(&self, why: String) {
        let mut waiting = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if waiting.len() < Self::MAX && !waiting.contains(&why) {
            waiting.push(why);
        }
    }

    /// The waiting refusals, emptied.
    fn take(&self) -> Vec<String> {
        std::mem::take(&mut *self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// Keep `why` for the window and tell it there is a refusal to show.
fn refuse(app: &AppHandle, why: String) {
    eprintln!("[deep_link] {why}");
    app.state::<LinkRefusals>().push(why);
    let _ = app.emit("link-refused", ());
}

/// Why the links refused since the last call were not followed, each as a
/// sentence to show. The window calls this once its `link-refused` listener
/// is registered, and on each such event.
#[tauri::command]
pub fn take_link_refusals(state: tauri::State<LinkRefusals>) -> Vec<String> {
    state.take()
}

/// The view each `mdopener://open` link asked for, by the path it opened,
/// until the window opens that path and takes it. The window may not be
/// listening yet (a cold start), so the mode waits here like the path waits
/// in [`PendingFiles`].
#[derive(Default)]
pub struct LinkViewModes(pub LinkRequests);

/// The export format each `mdopener://export` link asked for, by the path it
/// opened, until the window opens that path and takes it. The link used to
/// emit `mcp://export` right after the open event: on a cold start nothing
/// was listening yet, so the request was lost, and on a warm start it could
/// open the dialog before the file had loaded (or for the document that was
/// open before it).
#[derive(Default)]
pub struct LinkExports(pub LinkRequests);

/// The heading each `mdopener://open` link asked for (`&heading=<slug>`, the
/// link a heading's "copy link" button makes), by the path it opened, until
/// the window opens that path and scrolls to it. The parameter used to be
/// ignored, so a copied heading link opened the document at its top.
#[derive(Default)]
pub struct LinkHeadings(Mutex<HashMap<String, String>>);

/// The `heading` of an `open` link, percent-decoded: `None` without one, or
/// for one that is empty, longer than 512 bytes or holds a control
/// character (no heading's slug does).
fn link_heading(query: &str) -> Option<String> {
    let params = parse_query(query);
    let (_, raw) = params.iter().find(|(k, _)| k == "heading")?;
    let heading = percent_decode(raw);
    (!heading.is_empty() && heading.len() <= 512 && !heading.chars().any(char::is_control))
        .then_some(heading)
}

/// One value a link asked for per path, waiting for the window to take it.
#[derive(Default)]
pub struct LinkRequests(Mutex<HashMap<String, &'static str>>);

impl LinkRequests {
    /// Keep `value` for `path`, or with `None` drop what an earlier link left.
    fn set(&self, path: &str, value: Option<&'static str>) {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        match value {
            Some(v) => map.insert(path.to_string(), v),
            None => map.remove(path),
        };
    }

    /// The value kept for `path`, removed so it applies once.
    fn take(&self, path: &str) -> Option<&'static str> {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(path)
    }
}

/// The `mode` of an `open` link: `None` without one, else `read` or `edit`.
/// Any other value refuses the link, as `/open` refuses it for agents: the
/// window would ignore it, and the link used to open the file in whatever
/// view it was, `mode=edit` included (the mode was never read).
fn link_mode(query: &str) -> Result<Option<&'static str>, String> {
    let params = parse_query(query);
    let Some((_, raw)) = params.iter().find(|(k, _)| k == "mode") else {
        return Ok(None);
    };
    match percent_decode(raw).as_str() {
        "read" => Ok(Some("read")),
        "edit" => Ok(Some("edit")),
        other => Err(format!(
            "Link not opened: mode={} is not a view. Use mode=read or mode=edit, or leave \
             mode out.",
            shown(other)
        )),
    }
}

/// The heading an `mdopener://open` link asked for `path` (a slug), removed
/// so it applies once, or `None`. The window calls this after opening a
/// file from a link and scrolls to that heading.
#[tauri::command]
pub fn take_link_heading(path: String, state: tauri::State<LinkHeadings>) -> Option<String> {
    let mut map = state.0.lock().unwrap_or_else(|e| e.into_inner());
    map.remove(&path)
}

/// The view an `mdopener://open` link asked for `path` (`"read"` or
/// `"edit"`), removed so it applies once, or `None`. The window calls this
/// after opening a file from a link.
#[tauri::command]
pub fn take_link_view_mode(
    path: String,
    state: tauri::State<LinkViewModes>,
) -> Option<&'static str> {
    state.0.take(&path)
}

/// The export format an `mdopener://export` link asked for `path`, removed
/// so it applies once, or `None`. The window calls this after opening a file
/// from a link and opens the export dialog with that format.
#[tauri::command]
pub fn take_link_export(path: String, state: tauri::State<LinkExports>) -> Option<&'static str> {
    state.0.take(&path)
}

/// Queue `abs` for the window and tell it to open it.
fn open_path(app: &AppHandle, abs: String) {
    // Buffer the path for a window not yet listening for `file-opened` (a
    // cold start), as handle_opened() in file_handler.rs does.
    app.state::<PendingFiles>().queue([abs.clone()]);

    // `file-opened` is the live event the frontend listens for.
    let _ = app.emit("file-opened", vec![abs]);
}

/// The formats an export link may ask for, as the app's `/export` takes them.
const LINK_EXPORT_FORMATS: &[&str] = &["pdf", "docx", "html", "epub"];

/// The `format` of an `export` link, `pdf` when it has none. Any other value
/// refuses the link: it used to be passed on as given, so `format=PDF` or
/// `format=md` opened the export dialog with no format selected and no word
/// of why, while `/export` refuses such a format for agents.
fn link_format(query: &str) -> Result<&'static str, String> {
    let params = parse_query(query);
    let Some((_, raw)) = params.iter().find(|(k, _)| k == "format") else {
        return Ok("pdf");
    };
    let format = percent_decode(raw);
    LINK_EXPORT_FORMATS
        .iter()
        .find(|f| **f == format)
        .copied()
        .ok_or_else(|| {
            format!(
                "Link not opened: format={} is not an export format. Use format=pdf, docx, \
                 html or epub (lowercase), or leave format out for pdf.",
                shown(&format)
            )
        })
}

/// The view an `export` link opens its file in: always `read`, which
/// exporting needs (the dialog's exports fail in Edit view). `mode=read` is
/// accepted, as for `open`; `mode=edit` and any other value refuse the link
/// with the reason, as `open` refuses an unknown mode. The mode used to
/// be ignored, so an export link opened the file in whatever view it was and
/// the export failed from Edit view.
fn link_export_mode(query: &str) -> Result<&'static str, String> {
    match link_mode(query)? {
        None | Some("read") => Ok("read"),
        Some(_) => Err(
            "Link not opened: an export link cannot use mode=edit, because exporting needs \
             Read view. Use mode=read or leave mode out."
                .to_string(),
        ),
    }
}

// ── Tiny query-string helpers ─────────────────────────────────────────────────

/// Parse `key=value&key=value` into a Vec of owned pairs (no external deps).
fn parse_query(query: &str) -> Vec<(String, String)> {
    query
        .split('&')
        .filter(|s| !s.is_empty())
        .filter_map(|pair| {
            pair.split_once('=')
                .map(|(k, v)| (k.to_string(), v.to_string()))
        })
        .collect()
}

/// Decode percent-encoded sequences and replace `+` with space.
fn percent_decode(s: &str) -> String {
    urlencoding::decode(s)
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| s.replace('+', " "))
}

#[cfg(test)]
mod tests {
    use super::{
        link_export_mode, link_format, link_heading, link_mode, link_target, parse_link, shown,
        Link, LinkRefusals, LinkRequests,
    };

    /// A refusal is shown to the person who followed the link, so each says
    /// that the link was not opened and ends on what to change.
    fn assert_actionable(why: &str) {
        assert!(why.starts_with("Link not opened: "), "{why}");
        assert!(why.ends_with('.'), "{why}");
        assert!(
            ["Use ", "Add ", "Point ", "Fix "]
                .iter()
                .any(|fix| why.contains(fix)),
            "no next step: {why}"
        );
        assert!(!why.chars().any(char::is_control), "{why:?}");
    }

    /// A link that could not be followed was logged to stderr and nothing
    /// else, so following it did nothing. Each now has words for the window.
    #[test]
    fn refused_links_say_why_and_what_to_change() {
        assert_eq!(parse_link("https://example.com/a.md"), None);
        assert_eq!(parse_link("mdopener:open?path=x"), None);

        let e = parse_link("mdopener://frob?path=%2Fa.md")
            .unwrap()
            .unwrap_err();
        assert_actionable(&e);
        assert!(
            e.contains("\"mdopener://frob\" is not a link Ashlr MD knows"),
            "{e}"
        );
        assert!(e.contains("mdopener://open?path=<file>"), "{e}");
        let e = parse_link("mdopener://").unwrap().unwrap_err();
        assert_actionable(&e);

        for no_path in [
            "mdopener://open",
            "mdopener://open/?mode=read",
            "mdopener://export?",
        ] {
            let e = parse_link(no_path).unwrap().unwrap_err();
            assert_actionable(&e);
            assert!(e.contains("it names no file"), "{no_path}: {e}");
            assert!(
                e.contains("mdopener://open?path=%2FUsers%2Fme%2Fnotes.md"),
                "{e}"
            );
        }

        let d = Scratch(std::env::temp_dir().join(format!("deep-link-why-{}", std::process::id())));
        std::fs::create_dir_all(&d.0).unwrap();
        let md = d.0.join("notes.md");
        std::fs::write(&md, "# hi").unwrap();
        let canon = std::fs::canonicalize(&md)
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let open =
            |rest: &str| parse_link(&format!("mdopener://open?{}{rest}", query(&md))).unwrap();
        let export =
            |rest: &str| parse_link(&format!("mdopener://export/?{}{rest}", query(&md))).unwrap();

        assert_eq!(
            open("&mode=edit&heading=intro"),
            Ok(Link::Open {
                path: canon.clone(),
                mode: Some("edit"),
                heading: Some("intro".to_string()),
            })
        );
        assert_eq!(
            export("&format=docx&mode=read"),
            Ok(Link::Export {
                path: canon.clone(),
                format: "docx",
            })
        );

        let e = open("&mode=write").unwrap_err();
        assert_actionable(&e);
        assert!(e.contains("mode=write is not a view"), "{e}");
        let e = export("&format=PDF").unwrap_err();
        assert_actionable(&e);
        assert!(e.contains("format=PDF is not an export format"), "{e}");
        let e = export("&mode=edit").unwrap_err();
        assert_actionable(&e);
        assert!(e.contains("exporting needs Read view"), "{e}");

        // The path is refused before the mode: a link to a missing file says
        // the file is missing.
        let missing = d.0.join("gone.md");
        let e = parse_link(&format!("mdopener://open?{}&mode=write", query(&missing)))
            .unwrap()
            .unwrap_err();
        assert_actionable(&e);
        assert!(
            e.contains("gone.md\" is not there (moved, renamed or deleted)"),
            "{e}"
        );
        assert!(e.contains("File > Open"), "{e}");

        let txt = d.0.join("notes.txt");
        std::fs::write(&txt, "hi").unwrap();
        let hidden = d.0.join(".env.md");
        std::fs::write(&hidden, "TOKEN=1").unwrap();
        for p in [txt, hidden, d.0.clone()] {
            let e = parse_link(&format!("mdopener://export?{}", query(&p)))
                .unwrap()
                .unwrap_err();
            assert_actionable(&e);
            assert!(e.contains("is not a Markdown document"), "{p:?}: {e}");
            assert!(e.contains(".md, .markdown, .mdown, .mkd or .mdx"), "{e}");
            // The window is not told what an agent would be.
            assert!(!e.contains("agents"), "{e}");
        }
    }

    /// Any page can launch a link, so what a refusal quotes from it is kept
    /// to one readable line.
    #[test]
    fn refusals_quote_link_values_on_one_short_line() {
        assert_eq!(shown("a\nb\tc\u{7}"), "a b c ");
        assert_eq!(shown("/n/notes.md"), "/n/notes.md");
        let long = format!("/{}/notes.md", "é".repeat(300));
        let s = shown(&long);
        assert_eq!(s.chars().count(), 121);
        assert!(s.starts_with('\u{2026}') && s.ends_with("/notes.md"), "{s}");

        let e = parse_link(&format!("mdopener://open?path={}.md", "a%0A".repeat(400)))
            .unwrap()
            .unwrap_err();
        assert_actionable(&e);
        assert!(e.chars().count() < 400, "{e}");
    }

    /// Refusals wait for a window that is not listening yet (a link that
    /// starts the app), bounded, and are shown once.
    #[test]
    fn refusals_wait_for_the_window_and_are_taken_once() {
        let r = LinkRefusals::default();
        assert!(r.take().is_empty());
        r.push("a".to_string());
        r.push("a".to_string());
        r.push("b".to_string());
        assert_eq!(r.take(), ["a", "b"]);
        assert!(r.take().is_empty());
        for n in 0..10 {
            r.push(n.to_string());
        }
        assert_eq!(r.take(), ["0", "1", "2", "3"]);
    }

    /// A heading's copied link (`&heading=<slug>`) opened its document at
    /// the top: the parameter was never read.
    #[test]
    fn open_links_read_their_heading() {
        assert_eq!(link_heading("path=%2Fa.md"), None);
        assert_eq!(
            link_heading("path=%2Fa.md&heading=caf%C3%A9-menu"),
            Some("café-menu".to_string())
        );
        assert_eq!(
            link_heading("heading=a%20b&path=x"),
            Some("a b".to_string())
        );
        assert_eq!(link_heading("heading="), None);
        assert_eq!(link_heading("heading=a%0Ab"), None);
        assert_eq!(link_heading(&format!("heading={}", "a".repeat(513))), None);
    }

    /// An export link ignored `mode`, so it exported from whatever view the
    /// file was in, and Edit view cannot export. Other parameters are
    /// ignored, as `open` links ignore them.
    #[test]
    fn export_links_open_in_read_view() {
        assert_eq!(link_export_mode("path=%2Fa.md"), Ok("read"));
        assert_eq!(link_export_mode("path=%2Fa.md&mode=read"), Ok("read"));
        let e = link_export_mode("path=%2Fa.md&mode=edit").unwrap_err();
        assert!(e.contains("exporting needs Read view"), "{e}");
        let e = link_export_mode("mode=Edit").unwrap_err();
        assert!(e.contains("Use mode=read or mode=edit"), "{e}");
        // Unknown parameters are ignored by both kinds of link.
        let q = "path=%2Fa.md&foo=1&format=docx&bare";
        assert_eq!(link_mode(q), Ok(None));
        assert_eq!(link_export_mode(q), Ok("read"));
        assert_eq!(link_format(q), Ok("docx"));
    }

    /// An export link's request used to be an event sent with the open, lost
    /// on a cold start; it now waits per path until the window takes it, once.
    #[test]
    fn link_requests_wait_per_path_and_apply_once() {
        let r = LinkRequests::default();
        r.set("/a.md", Some("docx"));
        r.set("/b.md", Some("pdf"));
        assert_eq!(r.take("/c.md"), None);
        assert_eq!(r.take("/a.md"), Some("docx"));
        assert_eq!(r.take("/a.md"), None);
        // A later link for the same file replaces or clears the request.
        r.set("/b.md", Some("epub"));
        r.set("/a.md", Some("html"));
        r.set("/a.md", None);
        assert_eq!(r.take("/a.md"), None);
        assert_eq!(r.take("/b.md"), Some("epub"));
    }

    /// An export link's `format` was passed on as given, so a misspelt one
    /// opened the dialog with nothing selected and no word of why.
    #[test]
    fn export_links_take_only_known_formats() {
        assert_eq!(link_format("path=%2Fa.md"), Ok("pdf"));
        for f in ["pdf", "docx", "html", "epub"] {
            assert_eq!(link_format(&format!("format={f}&path=x")), Ok(f));
        }
        for bad in ["format=PDF", "format=md", "format=", "format=pdf%20"] {
            let e = link_format(bad).unwrap_err();
            assert!(
                e.contains("Use format=pdf, docx, html or epub"),
                "{bad}: {e}"
            );
        }
    }

    /// `mode` was documented (`&mode=edit`) but never read, so a link (and
    /// `mdopen --edit` with the app closed) opened in whatever view it was.
    #[test]
    fn links_read_their_mode() {
        assert_eq!(link_mode("path=%2Fa.md"), Ok(None));
        assert_eq!(link_mode("path=%2Fa.md&mode=edit"), Ok(Some("edit")));
        assert_eq!(link_mode("mode=read&path=%2Fa.md"), Ok(Some("read")));
        for bad in ["mode=Edit", "mode=", "mode=write", "mode=edit%20"] {
            let e = link_mode(bad).unwrap_err();
            assert!(e.contains("Use mode=read or mode=edit"), "{bad}: {e}");
        }
    }

    /// A scratch directory removed on drop.
    struct Scratch(std::path::PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn query(p: &std::path::Path) -> String {
        format!("path={}", urlencoding::encode(&p.to_string_lossy()))
    }

    /// Any page or program can launch a `mdopener://` link, and it used to
    /// open whatever path it named, for agents to read through `/content`.
    #[test]
    fn links_open_only_markdown_documents() {
        let d = Scratch(std::env::temp_dir().join(format!("deep-link-{}", std::process::id())));
        std::fs::create_dir_all(&d.0).unwrap();
        let md = d.0.join("notes.md");
        std::fs::write(&md, "# hi").unwrap();
        let canon = std::fs::canonicalize(&md).unwrap();
        assert_eq!(link_target(&query(&md)).unwrap(), canon.to_string_lossy());
        // Encoded twice, the path is not decoded twice.
        let twice = format!("path={}", urlencoding::encode(&query(&md)[5..]));
        assert!(link_target(&twice).is_err());

        let key = d.0.join("id_rsa");
        std::fs::write(&key, "PRIVATE KEY").unwrap();
        let env = d.0.join(".env.md");
        std::fs::write(&env, "TOKEN=1").unwrap();
        let mut refused = vec![
            key.clone(),
            env,
            d.0.join("missing.md"),
            d.0.join("..").join("x.txt"),
        ];
        #[cfg(unix)]
        {
            let link = d.0.join("link.md");
            std::os::unix::fs::symlink(&key, &link).unwrap();
            refused.push(link);
        }
        for p in refused {
            assert!(link_target(&query(&p)).is_err(), "{p:?}");
        }
        assert!(link_target("mode=read").is_err());
    }
}
