//! Shared application state.

use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;

use gellyfin_core::models::QuickConnect;
use gellyfin_core::{Device, Server, Session};
use tauri::async_runtime::JoinHandle;
use tokio::sync::{Mutex, RwLock};

use crate::discord::Discord;
use crate::player::Player;

/// Why a playback has to end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopReason {
    /// The user stopped it; the UI must leave the player.
    Stopped,
    /// Another playback takes its place; the UI stays in the player.
    Replaced,
}

/// Lets a command ask the watching task to end its playback.
#[derive(Debug, Default)]
pub struct StopSignal(AtomicU8);

impl StopSignal {
    const RUNNING: u8 = 0;
    const STOPPED: u8 = 1;
    const REPLACED: u8 = 2;

    /// Asks the playback to end.
    pub fn request(&self, reason: StopReason) {
        let value: u8 = match reason {
            StopReason::Stopped => StopSignal::STOPPED,
            StopReason::Replaced => StopSignal::REPLACED,
        };
        self.0.store(value, Ordering::Relaxed);
    }

    /// The pending request, if any.
    pub fn requested(&self) -> Option<StopReason> {
        match self.0.load(Ordering::Relaxed) {
            StopSignal::RUNNING => None,
            StopSignal::REPLACED => Some(StopReason::Replaced),
            _ => Some(StopReason::Stopped),
        }
    }
}

/// A playback in progress and the task that watches it.
pub struct ActivePlayback {
    /// Asks the watching task to end the playback.
    pub stop: Arc<StopSignal>,
    /// The watching task; finished once the server knows playback stopped.
    pub task: JoinHandle<()>,
}

/// Everything the commands share. The access token lives only here, in memory.
pub struct AppState {
    /// How this installation identifies itself to servers.
    pub device: Device,
    /// The embedded media player.
    pub player: Player,
    /// Discord Rich Presence.
    pub discord: Discord,
    /// The server the user connected to, before login.
    pub server: Mutex<Option<Server>>,
    /// The signed-in session.
    pub session: RwLock<Option<Session>>,
    /// Whole hours the user has watched, for Rich Presence; zero until the stats were loaded.
    pub watched_hours: AtomicU64,
    /// The playback in progress. Its lock also serializes starting and stopping.
    pub playback: Mutex<Option<ActivePlayback>>,
    /// Keeps `play` calls in order while they fetch their plan; stopping never takes it.
    pub starting: Mutex<()>,
    /// How many stops were requested; a play that sees it change while fetching is cancelled.
    pub stop_requests: AtomicU64,
    /// A Quick Connect sign-in waiting for the user to approve it.
    pub quick_connect: Mutex<Option<QuickConnect>>,
    /// Whether what is playing is shown on Discord.
    pub discord_enabled: AtomicBool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_signal_remembers_the_reason() {
        let signal: StopSignal = StopSignal::default();
        assert_eq!(signal.requested(), None);
        signal.request(StopReason::Replaced);
        assert_eq!(signal.requested(), Some(StopReason::Replaced));
        signal.request(StopReason::Stopped);
        assert_eq!(signal.requested(), Some(StopReason::Stopped));
    }
}
