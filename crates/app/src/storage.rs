//! Keeps the session across launches, in the Windows Credential Manager (encrypted by
//! Windows for the current user). The password is never stored: only the access token.

use cnida_core::SavedSession;

#[cfg(mobile)]
use self::memory_keyring as keyring;
use keyring::Entry;

/// Stands in for the `keyring` crate on Android and iOS, which keyring 4 does not support
/// out of the box.
/// shortcut: sessions live only until the app exits, so every launch asks for a sign-in;
/// move to a keystore-backed store (Android Keystore, iOS Keychain) before shipping mobile.
#[cfg(mobile)]
mod memory_keyring {
    use std::collections::BTreeMap;
    use std::fmt::{self, Display, Formatter};
    use std::sync::{Mutex, MutexGuard, PoisonError};

    static CREDENTIALS: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

    /// The only failure of a memory store: nothing saved under that name.
    #[derive(Debug)]
    pub enum Error {
        /// No credential under that name.
        NoEntry,
    }

    impl Display for Error {
        fn fmt(&self, formatter: &mut Formatter<'_>) -> fmt::Result {
            formatter.write_str("no saved credential")
        }
    }

    /// Same shape as `keyring::Result`.
    pub type Result<T> = std::result::Result<T, Error>;

    /// One named credential.
    pub struct Entry {
        account: String,
    }

    impl Entry {
        /// The credential named `account`; one app, so the service is implied.
        pub fn new(_service: &str, account: &str) -> Result<Entry> {
            Ok(Entry {
                account: account.to_owned(),
            })
        }

        /// The saved text.
        pub fn get_password(&self) -> Result<String> {
            credentials()
                .get(&self.account)
                .cloned()
                .ok_or(Error::NoEntry)
        }

        /// Saves `password`, replacing what was there.
        pub fn set_password(&self, password: &str) -> Result<()> {
            credentials().insert(self.account.clone(), password.to_owned());
            Ok(())
        }

        /// Removes the credential.
        pub fn delete_credential(&self) -> Result<()> {
            credentials()
                .remove(&self.account)
                .map(drop)
                .ok_or(Error::NoEntry)
        }
    }

    fn credentials() -> MutexGuard<'static, BTreeMap<String, String>> {
        // A panic while holding the lock leaves whole entries behind: still usable.
        CREDENTIALS.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

// The app's former name: saved sign-ins live under it, so it stays.
const SERVICE: &str = "Gellyfin";
/// The credential under which the session of the app is kept. Development builds use their
/// own, so that testing never replaces or removes the session of the installed app.
pub const ACCOUNT: &str = if cfg!(debug_assertions) {
    "session-dev"
} else {
    "session"
};

/// How many accounts are remembered. Each one has a credential of its own: Windows caps
/// the size of a credential, so they cannot share one.
const MAX_ACCOUNTS: usize = 5;

/// Name of the credential that holds the account at `index`; the first is the active one.
fn slot(account: &str, index: usize) -> String {
    if index == 0 {
        account.to_owned()
    } else {
        format!("{account}-{index}")
    }
}

/// Every saved account. The first one is the account in use.
pub fn load_all(account: &str) -> Vec<SavedSession> {
    (0..MAX_ACCOUNTS)
        .filter_map(|index: usize| -> Option<SavedSession> { load(&slot(account, index)) })
        .collect()
}

/// Replaces the saved accounts by `sessions`, in that order.
pub fn save_all(account: &str, sessions: &[SavedSession]) {
    for index in 0..MAX_ACCOUNTS {
        match sessions.get(index) {
            Some(saved) => save(&slot(account, index), saved),
            None => clear(&slot(account, index)),
        }
    }
}

/// Where `saved` goes in `all`: first, replacing an older entry for the same user on the
/// same server, and pushing out the oldest account when the list is full.
fn put_first(mut all: Vec<SavedSession>, saved: SavedSession) -> Vec<SavedSession> {
    all.retain(|other: &SavedSession| -> bool {
        other.server_url != saved.server_url || other.user_id != saved.user_id
    });
    all.insert(0, saved);
    all.truncate(MAX_ACCOUNTS);
    all
}

/// Saves `saved` as the account in use, keeping the others.
pub fn remember(account: &str, saved: SavedSession) {
    save_all(account, &put_first(load_all(account), saved));
}

fn read(account: &str) -> keyring::Result<String> {
    Entry::new(SERVICE, account)?.get_password()
}

/// The saved session, if there is a usable one.
pub fn load(account: &str) -> Option<SavedSession> {
    let json: String = match read(account) {
        Ok(json) => json,
        Err(error) => {
            // On mobile the stand-in store has no other error: one arm covers both builds.
            if !matches!(error, keyring::Error::NoEntry) {
                eprintln!("cnida: cannot read the saved session: {error}");
            }
            return None;
        }
    };
    match serde_json::from_str(&json) {
        Ok(saved) => Some(saved),
        Err(error) => {
            // Written by another version, or damaged: useless, so remove it.
            eprintln!("cnida: the saved session is unreadable: {error}");
            clear(account);
            None
        }
    }
}

/// Saves the session. A failure only costs the user a sign-in at the next launch.
pub fn save(account: &str, saved: &SavedSession) {
    let stored: keyring::Result<()> = match serde_json::to_string(saved) {
        Ok(json) => Entry::new(SERVICE, account)
            .and_then(|entry: Entry| -> keyring::Result<()> { entry.set_password(&json) }),
        Err(error) => {
            eprintln!("cnida: cannot encode the session: {error}");
            return;
        }
    };
    if let Err(error) = stored {
        eprintln!("cnida: cannot save the session: {error}");
    }
}

/// Removes the saved session, if any.
pub fn clear(account: &str) {
    let removed: keyring::Result<()> = Entry::new(SERVICE, account)
        .and_then(|entry: Entry| -> keyring::Result<()> { entry.delete_credential() });
    if let Err(error) = removed {
        if !matches!(error, keyring::Error::NoEntry) {
            eprintln!("cnida: cannot remove the saved session: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A credential of its own, so the test never touches a real saved session.
    const TEST_ACCOUNT: &str = "session-self-test";

    fn sample() -> SavedSession {
        SavedSession {
            server_url: "https://tv.example".to_owned(),
            server_name: "Den".to_owned(),
            user_id: "u1".to_owned(),
            user_name: "neo".to_owned(),
            token: "tok123".to_owned(),
        }
    }

    #[test]
    fn session_survives_in_the_credential_manager_until_cleared() {
        clear(TEST_ACCOUNT);
        assert!(load(TEST_ACCOUNT).is_none());
        save(TEST_ACCOUNT, &sample());
        assert!(load(TEST_ACCOUNT) == Some(sample()));
        clear(TEST_ACCOUNT);
        assert!(load(TEST_ACCOUNT).is_none());
        // Clearing twice is not an error.
        clear(TEST_ACCOUNT);
    }

    #[test]
    fn newest_account_comes_first_without_duplicates() {
        let other: SavedSession = SavedSession {
            user_id: "u2".to_owned(),
            ..sample()
        };
        let refreshed: SavedSession = SavedSession {
            token: "tok456".to_owned(),
            ..sample()
        };
        let all: Vec<SavedSession> = put_first(put_first(Vec::new(), sample()), other.clone());
        assert!(all == vec![other.clone(), sample()]);
        // Signing in again as a known user replaces its entry instead of adding one.
        assert!(put_first(all, refreshed.clone()) == vec![refreshed, other]);
        assert_eq!(slot("session", 0), "session");
        assert_eq!(slot("session", 2), "session-2");
    }

    #[test]
    fn unreadable_content_is_discarded() {
        const ACCOUNT: &str = "session-self-test-damaged";
        Entry::new(SERVICE, ACCOUNT)
            .unwrap()
            .set_password("not json")
            .unwrap();
        assert!(load(ACCOUNT).is_none());
        assert!(matches!(read(ACCOUNT), Err(keyring::Error::NoEntry)));
    }
}
