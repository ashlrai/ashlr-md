//! The pure `localInference` gate (phantom #917 rules): config parsing and
//! base-URL validation with closed refusal codes. No network. Shared by the
//! app (`local_inference.rs`) and the `mdopener-mcp` sidecar (via `#[path]`),
//! so both apply exactly the same rules to `~/.ashlr/config.json`.

use serde_json::Value;

/// Default model, per phantom docs/LOCAL-INFERENCE.md.
pub const DEFAULT_LOCAL_MODEL: &str = "qwen3.8:27b";

pub const LOCAL_INFERENCE_PROVIDERS: [&str; 3] = ["ollama", "omlx", "openai-compat"];

const MAX_URL_LENGTH: usize = 2048;
const LOOPBACK_HOSTS: [&str; 3] = ["127.0.0.1", "[::1]", "localhost"];

/// Closed refusal codes, same strings as phantom #917.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocalUrlRefusal {
    BaseUrlInvalid,
    SchemeNotAllowed,
    UserinfoNotAllowed,
    QueryNotAllowed,
    FragmentNotAllowed,
    HostNotCanonical,
    PortInvalid,
    PathNotAllowed,
    RemoteNotAllowed,
    RemoteRequiresHttps,
}

impl LocalUrlRefusal {
    pub fn code(self) -> &'static str {
        match self {
            Self::BaseUrlInvalid => "base-url-invalid",
            Self::SchemeNotAllowed => "scheme-not-allowed",
            Self::UserinfoNotAllowed => "userinfo-not-allowed",
            Self::QueryNotAllowed => "query-not-allowed",
            Self::FragmentNotAllowed => "fragment-not-allowed",
            Self::HostNotCanonical => "host-not-canonical",
            Self::PortInvalid => "port-invalid",
            Self::PathNotAllowed => "path-not-allowed",
            Self::RemoteNotAllowed => "remote-not-allowed",
            Self::RemoteRequiresHttps => "remote-requires-https",
        }
    }
}

impl std::fmt::Display for LocalUrlRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalUrl {
    pub base_url: String,
    pub loopback: bool,
}

pub fn is_loopback_host(host: &str) -> bool {
    LOOPBACK_HOSTS.contains(&host.to_ascii_lowercase().as_str())
}

fn split_authority(authority: &str) -> Option<(&str, Option<&str>)> {
    if authority.starts_with('[') {
        let end = authority.find(']')?;
        let (host, tail) = authority.split_at(end + 1);
        if tail.is_empty() {
            return Some((host, None));
        }
        return tail.strip_prefix(':').map(|p| (host, Some(p)));
    }
    match authority.rfind(':') {
        None => Some((authority, None)),
        Some(i) => Some((&authority[..i], Some(&authority[i + 1..]))),
    }
}

fn safe_path(p: &str) -> bool {
    p.is_empty()
        || (p.starts_with('/')
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || "/._~-".contains(c)))
}

/// Validate a base URL. Loopback passes; anything else needs
/// `allow_remote` and https.
pub fn validate_local_base_url(raw: &str, allow_remote: bool) -> Result<LocalUrl, LocalUrlRefusal> {
    use LocalUrlRefusal as R;
    let url = raw.trim();
    if url.is_empty() || url.len() > MAX_URL_LENGTH {
        return Err(R::BaseUrlInvalid);
    }
    if !url.bytes().all(|b| (0x21..=0x7e).contains(&b)) || url.contains('\\') {
        return Err(R::BaseUrlInvalid);
    }
    let Some(colon) = url.find(':') else {
        return Err(R::BaseUrlInvalid);
    };
    let scheme = &url[..colon];
    if scheme.is_empty()
        || !scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        || !scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
    {
        return Err(R::BaseUrlInvalid);
    }
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "https" && scheme != "http" {
        return Err(R::SchemeNotAllowed);
    }
    let Some(after) = url[colon + 1..].strip_prefix("//") else {
        return Err(R::BaseUrlInvalid);
    };
    if url.contains('#') {
        return Err(R::FragmentNotAllowed);
    }
    if url.contains('?') {
        return Err(R::QueryNotAllowed);
    }
    let (authority, path) = match after.find('/') {
        Some(i) => (&after[..i], &after[i..]),
        None => (after, ""),
    };
    if authority.contains('@') {
        return Err(R::UserinfoNotAllowed);
    }
    let parsed = url::Url::parse(url).map_err(|_| R::BaseUrlInvalid)?;
    let Some((host_raw, port_raw)) = split_authority(authority) else {
        return Err(R::HostNotCanonical);
    };
    let host = host_raw.to_ascii_lowercase();
    // Url rewrites 0x7f.1, 2130706433 and percent-encoding; the raw text must
    // already be canonical so "loopback" means what was written.
    if host.is_empty() || parsed.host_str() != Some(host.as_str()) || host.ends_with('.') {
        return Err(R::HostNotCanonical);
    }
    if let Some(p) = port_raw {
        if p.is_empty() || p.len() > 5 || !p.bytes().all(|b| b.is_ascii_digit()) {
            return Err(R::PortInvalid);
        }
        match p.parse::<u32>() {
            Ok(n) if (1..=65535).contains(&n) => {}
            _ => return Err(R::PortInvalid),
        }
    }
    if !safe_path(path) {
        return Err(R::PathNotAllowed);
    }
    let trimmed = path.trim_end_matches('/');
    if !trimmed.is_empty()
        && trimmed[1..]
            .split('/')
            .any(|s| s.is_empty() || s == "." || s == "..")
    {
        return Err(R::PathNotAllowed);
    }
    if parsed.path().trim_end_matches('/') != trimmed {
        return Err(R::PathNotAllowed);
    }
    let loopback = is_loopback_host(&host);
    if !loopback {
        if !allow_remote {
            return Err(R::RemoteNotAllowed);
        }
        if scheme != "https" {
            return Err(R::RemoteRequiresHttps);
        }
    }
    let origin = parsed.origin().ascii_serialization();
    Ok(LocalUrl {
        base_url: format!("{origin}{trimmed}"),
        loopback,
    })
}

/// Abliterated or uncensored weights (refusals removed). Matched by name.
pub fn is_abliterated_model(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    m.contains("abliterat") || m.contains("uncensored")
}

fn provider_default_base_url(provider: &str) -> Option<&'static str> {
    match provider {
        "ollama" => Some("http://127.0.0.1:11434/v1"),
        "omlx" => Some("http://127.0.0.1:8000/v1"),
        _ => None,
    }
}

/// A validated `localInference` block.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalInferenceConfig {
    pub provider: String,
    pub base_url: String,
    pub loopback: bool,
    pub model: String,
    pub allow_remote: bool,
    pub offline: bool,
}

/// Parse a raw `localInference` value. `Ok(None)` means off. Problems are
/// value-free (no URL or model text).
pub fn parse_local_inference(
    value: Option<&Value>,
) -> Result<Option<LocalInferenceConfig>, String> {
    let Some(v) = value.filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let Some(obj) = v.as_object() else {
        return Err(
            "localInference: must be a JSON object in ~/.ashlr/config.json; run `mdopener-mcp setup --local` to print a valid block."
                .into(),
        );
    };
    let Some(provider) = obj
        .get("provider")
        .and_then(Value::as_str)
        .filter(|p| LOCAL_INFERENCE_PROVIDERS.contains(p))
    else {
        return Err(format!(
            "localInference.provider: must be one of {} in ~/.ashlr/config.json; run `mdopener-mcp setup --local` to print a valid block.",
            LOCAL_INFERENCE_PROVIDERS.join(", ")
        ));
    };
    let allow_remote = match obj.get("allowRemote") {
        None => false,
        Some(Value::Bool(b)) => *b,
        Some(_) => {
            return Err(
                "localInference.allowRemote: must be a boolean (true or false) in ~/.ashlr/config.json."
                    .into(),
            )
        }
    };
    let offline = match obj.get("offline") {
        None => false,
        Some(Value::Bool(b)) => *b,
        Some(_) => return Err(
            "localInference.offline: must be a boolean (true or false) in ~/.ashlr/config.json."
                .into(),
        ),
    };
    // Offline wins over allowRemote: only loopback is ever allowed.
    let allow_remote = allow_remote && !offline;
    let raw_url = match obj.get("baseUrl") {
        Some(Value::String(s)) => s.clone(),
        Some(_) => return Err("localInference.baseUrl: base-url-invalid; set it to a URL string such as \"http://127.0.0.1:11434/v1\" in ~/.ashlr/config.json".into()),
        None => match provider_default_base_url(provider) {
            Some(d) => d.to_string(),
            None => {
                return Err("localInference.baseUrl: required for provider openai-compat; add e.g. \"baseUrl\": \"http://127.0.0.1:1234/v1\" to localInference in ~/.ashlr/config.json".into())
            }
        },
    };
    let url = validate_local_base_url(&raw_url, allow_remote)
        .map_err(|why| format!("localInference.baseUrl: {why}"))?;
    let model = match obj.get("models").and_then(|m| m.get("coder")) {
        None => DEFAULT_LOCAL_MODEL.to_string(),
        Some(Value::String(s)) if !s.trim().is_empty() => s.trim().to_string(),
        Some(_) => {
            return Err(format!(
                "localInference.models.coder: must be a non-empty string in ~/.ashlr/config.json (for example \"{DEFAULT_LOCAL_MODEL}\")."
            ))
        }
    };
    if is_abliterated_model(&model) {
        return Err(format!(
            "localInference.models.coder: abliterated models are not allowed. Choose a standard model (for example \"{DEFAULT_LOCAL_MODEL}\") in ~/.ashlr/config.json."
        ));
    }
    Ok(Some(LocalInferenceConfig {
        provider: provider.to_string(),
        base_url: url.base_url,
        loopback: url.loopback,
        model,
        allow_remote,
        offline,
    }))
}

pub fn config_path() -> Option<std::path::PathBuf> {
    dirs::home_dir().map(|h| h.join(".ashlr").join("config.json"))
}

pub fn read_config_value() -> Option<Value> {
    let text = std::fs::read_to_string(config_path()?).ok()?;
    serde_json::from_str::<Value>(&text).ok()
}

/// The `localInference` block from `~/.ashlr/config.json`.
pub fn load() -> Result<Option<LocalInferenceConfig>, String> {
    let root = read_config_value();
    parse_local_inference(root.as_ref().and_then(|r| r.get("localInference")))
}

/// `localInference.offline` from the parsed config root. Fails closed: any
/// non-boolean value present counts as offline, so a typo never turns the
/// guarantee off. Absent means false (no change for existing users).
pub fn offline_from(root: Option<&Value>) -> bool {
    match root.and_then(|r| r.get("localInference")?.get("offline")) {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(_) => true,
    }
}

/// `localInference.allowRemote`, forced false when offline.
pub fn effective_allow_remote(root: Option<&Value>) -> bool {
    !offline_from(root)
        && root
            .and_then(|r| r.get("localInference")?.get("allowRemote")?.as_bool())
            .unwrap_or(false)
}

/// Offline mode from `~/.ashlr/config.json`.
pub fn offline() -> bool {
    offline_from(read_config_value().as_ref())
}

/// The refusal for any cloud call in offline mode. Value-free.
pub const OFFLINE_REFUSAL: &str = "Offline mode (localInference.offline in ~/.ashlr/config.json): cloud AI is disabled. No request was sent.";

/// When `offline` is set, `base` must already be an exact loopback URL
/// (`127.0.0.1`, `[::1]`, or `localhost`). Lookalikes are refused. Nothing
/// in the environment is consulted, so no variable can widen the set.
/// When `offline` is false this is a no-op: callers keep today's checks.
pub fn ensure_offline_loopback(offline: bool, base: &str) -> Result<(), String> {
    if !offline {
        return Ok(());
    }
    validate_local_base_url(base, false)
        .map(|_| ())
        .map_err(|why| {
            format!(
                "Offline mode (localInference.offline): host refused ({why}). No request was sent. Point localInference.baseUrl (or OLLAMA_HOST) at a loopback server, set \"offline\": false in ~/.ashlr/config.json, or run `mdopener-mcp setup --local`."
            )
        })
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// What a user may write for `baseUrl`, and the one canonical form the
    /// app then dials. Every refusal is a closed code, so a typo never turns
    /// into a request to another host.
    #[test]
    fn base_urls_are_accepted_in_one_canonical_form_or_refused_with_a_code() {
        let cases: [(&str, Result<&str, &str>); 24] = [
            ("  http://localhost  ", Ok("http://localhost")),
            ("HTTP://LocalHost:11434/V1", Ok("http://localhost:11434/V1")),
            ("http://localhost:80/v1", Ok("http://localhost/v1")),
            ("http://localhost/v1//", Ok("http://localhost/v1")),
            ("http://[::1]", Ok("http://[::1]")),
            ("http://[::1]:8000", Ok("http://[::1]:8000")),
            ("http://localhost:/v1", Err("port-invalid")),
            ("http://127.0.0.1:0", Err("port-invalid")),
            ("http://127.0.0.1:65536", Err("base-url-invalid")),
            ("http://[0:0:0:0:0:0:0:1]/v1", Err("host-not-canonical")),
            ("http://[::ffff:127.0.0.1]/", Err("host-not-canonical")),
            ("http://127.1/", Err("host-not-canonical")),
            ("http://localhost//v1", Err("path-not-allowed")),
            ("http://localhost/a/../b", Err("path-not-allowed")),
            ("http://localhost/v1/.", Err("path-not-allowed")),
            ("http://localhost/%41", Err("path-not-allowed")),
            ("http://localhost/v1/?", Err("query-not-allowed")),
            ("http://localhost/v1#", Err("fragment-not-allowed")),
            ("http://me@localhost/v1", Err("userinfo-not-allowed")),
            ("ftp://localhost", Err("scheme-not-allowed")),
            ("http:/localhost", Err("base-url-invalid")),
            ("http://", Err("base-url-invalid")),
            ("http://[::1", Err("base-url-invalid")),
            ("http://localhost/a b", Err("base-url-invalid")),
        ];
        for (raw, want) in cases {
            let got = validate_local_base_url(raw, false)
                .map(|u| u.base_url)
                .map_err(LocalUrlRefusal::code);
            assert_eq!(got.as_deref().map_err(|e| *e), want, "{raw:?}");
        }
    }

    /// The config block a user hand-edits: each mistake names the key to fix
    /// and never echoes the value.
    #[test]
    fn a_hand_edited_block_is_parsed_or_refused_naming_the_key() {
        let err = |v: serde_json::Value| parse_local_inference(Some(&v)).unwrap_err();

        assert_eq!(parse_local_inference(None), Ok(None));
        assert_eq!(parse_local_inference(Some(&json!(null))), Ok(None));
        assert!(err(json!("ollama")).starts_with("localInference: must be a JSON object"));
        assert!(err(json!({})).contains("localInference.provider"));
        assert!(err(json!({"provider": "gpt"})).contains("ollama, omlx, openai-compat"));
        assert!(err(json!({"provider": "ollama", "allowRemote": "yes"}))
            .contains("localInference.allowRemote"));
        assert!(err(json!({"provider": "ollama", "offline": 1})).contains("localInference.offline"));
        assert!(err(json!({"provider": "openai-compat"}))
            .contains("baseUrl\": \"http://127.0.0.1:1234/v1"));
        assert_eq!(
            err(json!({"provider": "ollama", "baseUrl": 7})),
            "localInference.baseUrl: base-url-invalid; set it to a URL string such as \"http://127.0.0.1:11434/v1\" in ~/.ashlr/config.json"
        );
        assert!(
            err(json!({"provider": "ollama", "models": {"coder": "  "}}))
                .contains("localInference.models.coder: must be a non-empty string")
        );
        let weights = err(json!({"provider": "ollama", "models": {"coder": "Qwen-Uncensored"}}));
        assert!(weights.contains("abliterated"), "{weights}");
        assert!(!weights.contains("Qwen-Uncensored"), "{weights}");

        let omlx = parse_local_inference(Some(&json!({"provider": "omlx"})))
            .unwrap()
            .unwrap();
        assert_eq!(omlx.base_url, "http://127.0.0.1:8000/v1");
        assert_eq!(omlx.model, DEFAULT_LOCAL_MODEL);
        let trimmed = parse_local_inference(Some(
            &json!({"provider": "ollama", "models": {"coder": " llama3 "}}),
        ))
        .unwrap()
        .unwrap();
        assert_eq!(trimmed.model, "llama3");
    }

    /// Off-machine servers need both the opt-in and https; loopback never
    /// does. Lookalike hosts (a loopback name as a subdomain or prefix) are
    /// remote, so the opt-in rule applies to them.
    #[test]
    fn a_remote_host_needs_the_opt_in_and_https() {
        let refuse = |raw: &str, allow: bool| {
            validate_local_base_url(raw, allow)
                .map(|u| u.base_url)
                .map_err(LocalUrlRefusal::code)
        };
        assert_eq!(
            refuse("https://gpu.example.com/v1", false),
            Err("remote-not-allowed")
        );
        assert_eq!(
            refuse("http://gpu.example.com/v1", false),
            Err("remote-not-allowed")
        );
        assert_eq!(
            refuse("http://gpu.example.com/v1", true),
            Err("remote-requires-https")
        );
        assert_eq!(
            refuse("HTTPS://GPU.Example.com:8443/v1/", true),
            Ok("https://gpu.example.com:8443/v1".to_string())
        );
        for lookalike in [
            "http://localhost.evil.com",
            "http://127.0.0.1.evil.com",
            "http://localhost.:80",
        ] {
            assert!(refuse(lookalike, false).is_err(), "{lookalike}");
        }
        assert_eq!(
            refuse("http://localhost.evil.com", false),
            Err("remote-not-allowed")
        );
        // Loopback is flagged as such; a remote one is not.
        assert!(
            validate_local_base_url("http://LOCALHOST", false)
                .unwrap()
                .loopback
        );
        assert!(
            !validate_local_base_url("https://gpu.example.com", true)
                .unwrap()
                .loopback
        );
    }

    /// `offline` beats `allowRemote` in the parsed block, so a config that
    /// sets both still refuses every remote server.
    #[test]
    fn offline_wins_over_allow_remote_when_parsing() {
        let remote = json!({"provider": "openai-compat", "baseUrl": "https://gpu.example.com/v1", "allowRemote": true});
        let ok = parse_local_inference(Some(&remote)).unwrap().unwrap();
        assert!(!ok.loopback && ok.allow_remote && !ok.offline);

        let mut both = remote.clone();
        both["offline"] = json!(true);
        let err = parse_local_inference(Some(&both)).unwrap_err();
        assert_eq!(err, "localInference.baseUrl: remote-not-allowed");

        let loop_offline = json!({"provider": "ollama", "allowRemote": true, "offline": true});
        let cfg = parse_local_inference(Some(&loop_offline)).unwrap().unwrap();
        assert!(cfg.offline && !cfg.allow_remote && cfg.loopback);
    }

    /// The offline guarantee fails closed: a typo such as `"offline": "no"`
    /// counts as offline, absent or null as online, and offline forces
    /// `allowRemote` off.
    #[test]
    fn the_offline_flag_fails_closed() {
        let root = |v: serde_json::Value| json!({ "localInference": v });
        assert!(!offline_from(None));
        assert!(!offline_from(Some(&json!({}))));
        assert!(!offline_from(Some(&root(json!({})))));
        assert!(!offline_from(Some(&root(json!({"offline": null})))));
        assert!(!offline_from(Some(&root(json!({"offline": false})))));
        assert!(offline_from(Some(&root(json!({"offline": true})))));
        for typo in [json!("no"), json!("false"), json!(0), json!([]), json!({})] {
            assert!(
                offline_from(Some(&root(json!({ "offline": typo })))),
                "{typo}"
            );
        }

        assert!(effective_allow_remote(Some(&root(
            json!({"allowRemote": true})
        ))));
        assert!(!effective_allow_remote(Some(&root(
            json!({"allowRemote": "yes"})
        ))));
        assert!(!effective_allow_remote(Some(&root(
            json!({"allowRemote": true, "offline": true})
        ))));
        assert!(!effective_allow_remote(Some(&root(
            json!({"allowRemote": true, "offline": "x"})
        ))));
        assert!(!effective_allow_remote(None));
    }

    /// Offline mode lets only an exact loopback URL through, with a message
    /// that says nothing was sent and how to turn it off; online it is a
    /// no-op even for a URL that would otherwise be refused.
    #[test]
    fn offline_mode_dials_only_loopback() {
        for ok in [
            "http://127.0.0.1:11434",
            "http://[::1]:8000/v1",
            "http://localhost",
        ] {
            assert_eq!(ensure_offline_loopback(true, ok), Ok(()), "{ok}");
        }
        for bad in [
            "https://api.example.com",
            "http://localhost.evil.com",
            "http://127.0.0.2",
            "not a url",
            "",
        ] {
            let err = ensure_offline_loopback(true, bad).unwrap_err();
            assert!(err.contains("No request was sent"), "{bad}: {err}");
            assert!(err.contains("\"offline\": false"), "{bad}: {err}");
            assert_eq!(ensure_offline_loopback(false, bad), Ok(()), "{bad}");
        }
        let err = ensure_offline_loopback(true, "https://api.example.com").unwrap_err();
        assert!(err.contains("remote-not-allowed"), "{err}");
        assert!(!OFFLINE_REFUSAL.contains("http"));
    }

    #[test]
    fn model_names_without_refusals_are_the_only_ones_allowed() {
        for bad in [
            "llama3-abliterated",
            "Dolphin-UNCENSORED:7b",
            "x-abliterate",
        ] {
            assert!(is_abliterated_model(bad), "{bad}");
        }
        for ok in ["qwen3.8:27b", "llama3", ""] {
            assert!(!is_abliterated_model(ok), "{ok}");
        }
        assert!(is_loopback_host("LocalHost") && is_loopback_host("[::1]"));
        assert!(!is_loopback_host("::1") && !is_loopback_host("localhost."));
    }
}
