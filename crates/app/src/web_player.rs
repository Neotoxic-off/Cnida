//! The mobile player: a `<video>` element in the web UI. This side only tells the UI what
//! to play and do, and keeps the last state the UI reported, so playback reports and the
//! watch loop work as they do with the embedded player.

use std::sync::{Mutex, MutexGuard, PoisonError};

use cnida_core::models::{ExternalSubtitle, PlaybackPlan};
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter};

pub use crate::controls::{PlayerAction, PlayerState};

/// Why the player refused something.
pub type Error = tauri::Error;

/// Event that hands the UI a stream to play.
const LOAD_EVENT: &str = "video-load";
/// Event that hands the UI an action to apply to the `<video>` element.
const ACTION_EVENT: &str = "video-action";

/// A subtitle file for a `<track>` element.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VideoSubtitle<'a> {
    url: &'a str,
    title: &'a str,
    language: Option<&'a str>,
}

/// Payload of [`LOAD_EVENT`].
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VideoLoad<'a> {
    url: &'a str,
    start_seconds: f64,
    hls: bool,
    subtitles: Vec<VideoSubtitle<'a>>,
}

/// What the watch loop sees between `load` and the first report of the UI: loading, not
/// idle, so it neither fails nor ends.
fn loading_state() -> PlayerState {
    PlayerState {
        title: String::new(),
        position: 0.0,
        duration: 0.0,
        paused: false,
        buffering: true,
        volume: 100.0,
        muted: false,
        speed: 1.0,
        sub_scale: 1.0,
        sub_delay: 0.0,
        sub_pos: 100.0,
        chapters: Vec::new(),
        ended: false,
        idle: false,
        tracks: Vec::new(),
    }
}

/// The web view player.
pub struct Player {
    app: AppHandle,
    last_state: Mutex<PlayerState>,
}

impl Player {
    /// Creates a player that drives the `<video>` element of the UI of `app`.
    pub fn new(app: AppHandle) -> Player {
        Player {
            app,
            last_state: Mutex::new(PlayerState {
                idle: true,
                ..loading_state()
            }),
        }
    }

    /// Starts playing `plan`. The web view cannot send headers: the token is in the URLs.
    pub fn load(&self, plan: &PlaybackPlan, _auth_header: &str) -> Result<(), Error> {
        *self.locked_state() = loading_state();
        let subtitles: Vec<VideoSubtitle<'_>> = plan
            .external_subtitles
            .iter()
            .map(|subtitle: &ExternalSubtitle| -> VideoSubtitle<'_> {
                VideoSubtitle {
                    url: &subtitle.url,
                    title: &subtitle.title,
                    language: subtitle.language.as_deref(),
                }
            })
            .collect();
        let load: VideoLoad<'_> = VideoLoad {
            url: &plan.stream_url,
            start_seconds: plan.start_seconds,
            hls: plan.hls,
            subtitles,
        };
        self.app.emit(LOAD_EVENT, load)
    }

    /// Does nothing: the subtitles went to the UI with [`Player::load`].
    pub fn add_subtitles(&self, _subtitles: &[ExternalSubtitle]) {}

    /// Hands a user action to the UI, as the UI sent it.
    pub fn apply(&self, action: PlayerAction) -> Result<(), Error> {
        self.app.emit(ACTION_EVENT, action)
    }

    /// Freezes the picture on the current frame.
    pub fn pause(&self) {
        self.send_simple_action("pause");
    }

    /// Unloads the current stream.
    pub fn stop(&self) {
        self.send_simple_action("stop");
    }

    /// The last state the UI reported, under `title`.
    pub fn state(&self, title: &str) -> PlayerState {
        PlayerState {
            title: title.to_owned(),
            ..self.locked_state().clone()
        }
    }

    /// Keeps the state the UI reports for [`Player::state`].
    pub fn report_state(&self, state: PlayerState) {
        *self.locked_state() = state;
    }

    fn send_simple_action(&self, kind: &str) {
        if let Err(error) = self.app.emit(ACTION_EVENT, json!({ "type": kind })) {
            eprintln!("cnida: cannot send {kind} to the video player: {error}");
        }
    }

    fn locked_state(&self) -> MutexGuard<'_, PlayerState> {
        // A panic while holding the lock leaves a whole state behind: still usable.
        self.last_state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}
