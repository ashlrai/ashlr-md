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
    save_key(&entry(&account)?, &key)
}

/// Read the API key for `account`.  Returns `None` when no key is stored.
#[tauri::command(async)]
pub fn get_ai_key(account: String) -> Result<Option<String>, String> {
    read_key(&entry(&account)?)
}

/// Delete the stored API key for `account`.  A missing key is treated as success.
#[tauri::command(async)]
pub fn delete_ai_key(account: String) -> Result<(), String> {
    forget_key(&entry(&account)?)
}

/// Save `key` in `entry`. When the store holds duplicate items for it (the
/// Linux Secret Service after a reinstall), they are deleted and the key is
/// saved once. A save used to fail there ("Entry is matched by 2
/// credentials", with advice to unlock the store), while reads said no key
/// was stored and deleting "worked", so no key could ever be saved.
fn save_key(entry: &Entry, key: &str) -> Result<(), String> {
    match entry.set_password(key) {
        Err(KeyringError::Ambiguous(items)) => {
            delete_all(&items).map_err(|e| store_error("save the key", &e))?;
            entry
                .set_password(key)
                .map_err(|e| store_error("save the key", &e))
        }
        done => done.map_err(|e| store_error("save the key", &e)),
    }
}

/// The key in `entry`, or `None` when there is none. Duplicate items read as
/// no key: which one is current cannot be told, and saving a key again
/// ([`save_key`]) replaces them.
fn read_key(entry: &Entry) -> Result<Option<String>, String> {
    match entry.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(KeyringError::NoEntry) | Err(KeyringError::Ambiguous(_)) => Ok(None),
        Err(e) => Err(store_error("read the key", &e)),
    }
}

/// Delete the key in `entry`, every duplicate item included; no key is not
/// an error. Duplicates used to be left in place while this reported
/// success.
fn forget_key(entry: &Entry) -> Result<(), String> {
    match entry.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(KeyringError::Ambiguous(items)) => {
            delete_all(&items).map_err(|e| store_error("delete the key", &e))
        }
        Err(e) => Err(store_error("delete the key", &e)),
    }
}

/// Delete each of the duplicate items an `Ambiguous` error names; one
/// already gone is fine.
fn delete_all(items: &[Box<keyring::credential::Credential>]) -> Result<(), KeyringError> {
    for item in items {
        match item.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use keyring::credential::{Credential, CredentialApi};
    use std::sync::{Arc, Mutex};

    /// A store standing in for the Linux Secret Service: the items saved
    /// for one account. As there, an entry that matches more than one item
    /// answers `Ambiguous` with a credential for each, and a write to one
    /// that matches none creates an item.
    #[derive(Clone, Default)]
    struct Store(Arc<Mutex<Vec<(u32, String)>>>);

    impl Store {
        fn holding(values: &[&str]) -> Self {
            let store = Store::default();
            let mut items = store.0.lock().unwrap();
            for (id, v) in values.iter().enumerate() {
                items.push((id as u32, v.to_string()));
            }
            drop(items);
            store
        }
        fn values(&self) -> Vec<String> {
            self.0
                .lock()
                .unwrap()
                .iter()
                .map(|(_, v)| v.clone())
                .collect()
        }
        fn entry(&self) -> Entry {
            Entry::new_with_credential(Box::new(Matching(self.clone())))
        }
    }

    /// The entry for the account: matches every item in the store.
    struct Matching(Store);

    /// One stored item.
    struct Item(Store, u32);

    impl Matching {
        fn unique(&self) -> keyring::Result<u32> {
            let items = self.0 .0.lock().unwrap();
            match items.len() {
                0 => Err(KeyringError::NoEntry),
                1 => Ok(items[0].0),
                _ => Err(KeyringError::Ambiguous(
                    items
                        .iter()
                        .map(|(id, _)| Box::new(Item(self.0.clone(), *id)) as Box<Credential>)
                        .collect(),
                )),
            }
        }
    }

    impl CredentialApi for Matching {
        fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
            let value = String::from_utf8(secret.to_vec()).unwrap();
            match self.unique() {
                Ok(id) => Item(self.0.clone(), id).set_secret(secret),
                Err(KeyringError::NoEntry) => {
                    self.0 .0.lock().unwrap().push((99, value));
                    Ok(())
                }
                Err(e) => Err(e),
            }
        }
        fn get_secret(&self) -> keyring::Result<Vec<u8>> {
            Item(self.0.clone(), self.unique()?).get_secret()
        }
        fn delete_credential(&self) -> keyring::Result<()> {
            Item(self.0.clone(), self.unique()?).delete_credential()
        }
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
    }

    impl CredentialApi for Item {
        fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
            let mut items = self.0 .0.lock().unwrap();
            let item = items.iter_mut().find(|(id, _)| *id == self.1);
            let item = item.ok_or(KeyringError::NoEntry)?;
            item.1 = String::from_utf8(secret.to_vec()).unwrap();
            Ok(())
        }
        fn get_secret(&self) -> keyring::Result<Vec<u8>> {
            let items = self.0 .0.lock().unwrap();
            let item = items.iter().find(|(id, _)| *id == self.1);
            Ok(item.ok_or(KeyringError::NoEntry)?.1.clone().into_bytes())
        }
        fn delete_credential(&self) -> keyring::Result<()> {
            let mut items = self.0 .0.lock().unwrap();
            let before = items.len();
            items.retain(|(id, _)| *id != self.1);
            if items.len() == before {
                return Err(KeyringError::NoEntry);
            }
            Ok(())
        }
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
    }

    /// Save, read back, overwrite, delete, and delete again.
    #[test]
    fn a_key_saves_reads_back_and_deletes() {
        let store = Store::default();
        let entry = store.entry();
        assert_eq!(read_key(&entry), Ok(None));
        save_key(&entry, "first-test-value").unwrap();
        assert_eq!(read_key(&entry), Ok(Some("first-test-value".into())));
        save_key(&entry, "second-test-value").unwrap();
        assert_eq!(store.values(), ["second-test-value"]);
        forget_key(&entry).unwrap();
        assert_eq!(read_key(&entry), Ok(None));
        assert_eq!(
            forget_key(&entry),
            Ok(()),
            "no key to delete is not an error"
        );
    }

    /// The bug: with two stored items for the account (a stale one left by
    /// a reinstall), reads said no key, deleting said it worked and left
    /// both, and every save failed, so no key could be saved again.
    #[test]
    fn duplicate_items_are_replaced_by_one_saved_key() {
        let store = Store::holding(&["stale-test-value", "older-test-value"]);
        let entry = store.entry();
        assert_eq!(read_key(&entry), Ok(None));

        save_key(&entry, "new-test-value").unwrap();
        assert_eq!(store.values(), ["new-test-value"]);
        assert_eq!(read_key(&entry), Ok(Some("new-test-value".into())));
    }

    #[test]
    fn deleting_a_key_deletes_every_duplicate_item() {
        let store = Store::holding(&["stale-test-value", "older-test-value"]);
        forget_key(&store.entry()).unwrap();
        assert!(store.values().is_empty(), "{:?}", store.values());
    }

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
        assert!(store_error("read the key", &KeyringError::NoEntry)
            .starts_with("Could not read the key in "));
        assert!(store_error("delete the key", &KeyringError::NoEntry)
            .starts_with("Could not delete the key in "));
        assert!(store_error("make an entry", &KeyringError::NoEntry)
            .starts_with("Could not make an entry in "));
    }
}
