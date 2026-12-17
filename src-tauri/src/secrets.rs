//! Secure storage for AI provider API keys.
//!
//! Keys live in the OS-native secret store — macOS Keychain, Windows Credential
//! Manager, or the Linux Secret Service — via the `keyring` crate, instead of
//! plaintext `localStorage` in the webview.  This removes the highest-value
//! secret from any XSS blast radius: a malicious `.md` file that achieved script
//! execution can no longer read the key out of `localStorage`.
//!
//! The frontend addresses each key by a short `account` label (e.g.
//! `"anthropic"`) under a single service name, so additional providers can be
//! added without new commands.

use keyring::{Entry, Error as KeyringError};

/// Service name under which all Ashlr MD secrets are grouped in the keychain.
const SERVICE: &str = "app.mdopener.desktop";

/// The OS store the keys live in, and what to check when it refuses: the
/// name the OS gives its secure storage, and the step that most often fixes
/// a refusal there.
fn secret_store() -> (&'static str, &'static str) {
    if cfg!(target_os = "macos") {
        (
            "the macOS Keychain",
            "unlock the login keychain in Keychain Access, or allow Ashlr MD \
             in the keychain prompt, then try again",
        )
    } else if cfg!(windows) {
        (
            "Windows Credential Manager",
            "check that Credential Manager is working, then try again",
        )
    } else {
        (
            "the Secret Service",
            "unlock or start the Secret Service (gnome-keyring or KWallet), \
             then try again",
        )
    }
}

/// `e` as a user-facing failure of `verb` in the OS secret store: the raw
/// keyring text ("Platform secure storage failure", "user canceled the
/// operation") named nothing a person could act on, so the store and the
/// next step are said too.
fn store_error(verb: &str, e: &KeyringError) -> String {
    let (store, fix) = secret_store();
    format!("Could not {verb} in {store}: {e}. {fix}.")
}

fn entry(account: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, account).map_err(|e| store_error("make an entry", &e))
}

/// Store (or overwrite) the API key for `account` in the OS keychain.
#[tauri::command(async)]
pub fn set_ai_key(account: String, key: String) -> Result<(), String> {
    entry(&account)?
        .set_password(&key)
        .map_err(|e| store_error("save the key", &e))
}

/// Read the API key for `account`.  Returns `None` when no key is stored.
#[tauri::command(async)]
pub fn get_ai_key(account: String) -> Result<Option<String>, String> {
    match entry(&account)?.get_password() {
        Ok(key) => Ok(Some(key)),
        // No stored key, or duplicate entries (e.g. a stale entry left by a
        // reinstall on Linux Secret Service) — treat both as "no usable key".
        Err(KeyringError::NoEntry) | Err(KeyringError::Ambiguous(_)) => Ok(None),
        Err(e) => Err(store_error("read the key", &e)),
    }
}

/// Delete the stored API key for `account`.  A missing key is treated as success.
#[tauri::command(async)]
pub fn delete_ai_key(account: String) -> Result<(), String> {
    match entry(&account)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(KeyringError::NoEntry) | Err(KeyringError::Ambiguous(_)) => Ok(()),
        Err(e) => Err(store_error("delete the key", &e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The refusal names the OS store and ends on the step that fixes it.
    #[test]
    fn a_store_error_names_the_store_and_the_next_step() {
        let msg = store_error("save the key", &KeyringError::NoEntry);
        assert!(msg.starts_with("Could not save the key in "), "{msg}");
        assert!(msg.ends_with("then try again."), "{msg}");
        if cfg!(target_os = "macos") {
            assert!(msg.contains("macOS Keychain"), "{msg}");
            assert!(msg.contains("Keychain Access"), "{msg}");
        } else if cfg!(windows) {
            assert!(msg.contains("Credential Manager"), "{msg}");
        } else {
            assert!(msg.contains("Secret Service"), "{msg}");
            assert!(msg.contains("gnome-keyring"), "{msg}");
        }
    }

    /// The verb is the operation that failed, not a fixed one.
    #[test]
    fn a_store_error_names_what_was_done() {
        assert!(
            store_error("read the key", &KeyringError::NoEntry)
                .starts_with("Could not read the key in ")
        );
        assert!(
            store_error("delete the key", &KeyringError::NoEntry)
                .starts_with("Could not delete the key in ")
        );
        assert!(
            store_error("make an entry", &KeyringError::NoEntry)
                .starts_with("Could not make an entry in ")
        );
    }
}
