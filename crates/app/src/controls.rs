//! What the UI and the player exchange, whichever player plays: the state the controls
//! draw and the actions they send.

use serde::{Deserialize, Serialize};

/// Whether a track carries sound or subtitles.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrackKind {
    /// An audio track.
    Audio,
    /// A subtitle track.
    Subtitle,
}

/// One selectable audio or subtitle track of the playing file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Track {
    /// Player-side identifier, unique per kind.
    pub id: i64,
    /// Audio or subtitle.
    pub kind: TrackKind,
    /// Human-readable description.
    pub label: String,
    /// Language code from the file, when it has one.
    pub lang: Option<String>,
    /// Whether the track is the active one of its kind.
    pub selected: bool,
}

/// A named point in the playing file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Chapter {
    /// Name of the chapter; may be empty.
    pub title: String,
    /// Where it starts, in seconds.
    pub time: f64,
}

/// What the UI needs to draw the player controls.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerState {
    /// Title of what is playing.
    pub title: String,
    /// Current position in seconds.
    pub position: f64,
    /// Total duration in seconds; zero until the file is loaded.
    pub duration: f64,
    /// Whether playback is paused.
    pub paused: bool,
    /// Whether playback waits for the network.
    pub buffering: bool,
    /// Volume, 0 to 100.
    pub volume: f64,
    /// Whether sound is muted.
    pub muted: bool,
    /// Playback speed; 1 is normal.
    pub speed: f64,
    /// Subtitle size; 1 is normal.
    pub sub_scale: f64,
    /// Subtitle delay in seconds; positive shows them later.
    pub sub_delay: f64,
    /// Vertical subtitle position, 0 (top) to 100 (bottom).
    pub sub_pos: f64,
    /// Chapters of the file, in order.
    pub chapters: Vec<Chapter>,
    /// Whether the end of the file was reached.
    pub ended: bool,
    /// Whether the player has nothing loaded.
    pub idle: bool,
    /// Audio and subtitle tracks.
    pub tracks: Vec<Track>,
}

/// A user action on the player, as sent by the UI.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PlayerAction {
    /// Pause or resume.
    TogglePause,
    /// Jump to an absolute position.
    Seek {
        /// Target position in seconds.
        seconds: f64,
    },
    /// Change the volume.
    SetVolume {
        /// Target volume, 0 to 100.
        volume: f64,
    },
    /// Mute or unmute.
    ToggleMute,
    /// Change the playback speed.
    SetSpeed {
        /// Target speed; 1 is normal.
        speed: f64,
    },
    /// Change the subtitle size.
    SetSubScale {
        /// Target size; 1 is normal.
        scale: f64,
    },
    /// Shift the subtitles in time.
    SetSubDelay {
        /// Target delay in seconds.
        seconds: f64,
    },
    /// Move the subtitles up or down.
    SetSubPos {
        /// Target position, 0 (top) to 100 (bottom).
        position: f64,
    },
    /// Switch the audio track.
    SelectAudio {
        /// Track id.
        id: i64,
    },
    /// Switch the subtitle track, or turn subtitles off with `None`.
    SelectSubtitle {
        /// Track id, or `None` for no subtitles.
        id: Option<i64>,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(json: &str) -> PlayerAction {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn actions_parse_from_ui_json() {
        assert_eq!(
            parse(r#"{"type":"togglePause"}"#),
            PlayerAction::TogglePause
        );
        assert_eq!(
            parse(r#"{"type":"seek","seconds":12.5}"#),
            PlayerAction::Seek { seconds: 12.5 }
        );
        assert_eq!(
            parse(r#"{"type":"selectSubtitle","id":null}"#),
            PlayerAction::SelectSubtitle { id: None }
        );
        assert_eq!(
            parse(r#"{"type":"selectAudio","id":2}"#),
            PlayerAction::SelectAudio { id: 2 }
        );
        assert_eq!(
            parse(r#"{"type":"setSpeed","speed":1.5}"#),
            PlayerAction::SetSpeed { speed: 1.5 }
        );
        assert!(serde_json::from_str::<PlayerAction>(r#"{"type":"quit"}"#).is_err());
    }

    #[test]
    fn state_serializes_for_the_ui() {
        let state: PlayerState = PlayerState {
            title: "T".to_owned(),
            position: 1.0,
            duration: 2.0,
            paused: false,
            buffering: false,
            volume: 80.0,
            muted: false,
            speed: 1.0,
            sub_scale: 1.0,
            sub_delay: 0.0,
            sub_pos: 100.0,
            chapters: Vec::new(),
            ended: false,
            idle: false,
            tracks: vec![Track {
                id: 1,
                kind: TrackKind::Subtitle,
                label: "eng".to_owned(),
                lang: Some("eng".to_owned()),
                selected: true,
            }],
        };
        let json: serde_json::Value = serde_json::to_value(&state).unwrap();
        assert_eq!(json["tracks"][0]["kind"], "subtitle");
        assert_eq!(json["position"], 1.0);
    }
}
