//! Keeps the session across launches, in the Windows Credential Manager (encrypted by
//! Windows for the current user). The password is never stored: only the access token.

use gellyfin_core::SavedSession;
use keyring::Entry;

const SERVICE: &str = "Gellyfin";
/// The credential under which the session of the app is kept. Development builds use their
/// own, so that testing never replaces or removes the session of the installed app.
pub const ACCOUNT: &str = if cfg!(debug_assertions) {
    "session-dev"
} else {
    "session"
};

fn read(account: &str) -> keyring::Result<String> {
    Entry::new(SERVICE, account)?.get_password()
}

/// The saved session, if there is a usable one.
pub fn load(account: &str) -> Option<SavedSession> {
    let json: String = match read(account) {
        Ok(json) => json,
        Err(keyring::Error::NoEntry) => return None,
        Err(error) => {
            eprintln!("gellyfin: cannot read the saved session: {error}");
            return None;
        }
    };
    match serde_json::from_str(&json) {
        Ok(saved) => Some(saved),
        Err(error) => {
            // Written by another version, or damaged: useless, so remove it.
            eprintln!("gellyfin: the saved session is unreadable: {error}");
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
            eprintln!("gellyfin: cannot encode the session: {error}");
            return;
        }
    };
    if let Err(error) = stored {
        eprintln!("gellyfin: cannot save the session: {error}");
    }
}

/// Removes the saved session, if any.
pub fn clear(account: &str) {
    let removed: keyring::Result<()> = Entry::new(SERVICE, account)
        .and_then(|entry: Entry| -> keyring::Result<()> { entry.delete_credential() });
    match removed {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(error) => eprintln!("gellyfin: cannot remove the saved session: {error}"),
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
