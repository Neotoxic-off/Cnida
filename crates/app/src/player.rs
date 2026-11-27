//! The embedded media player: libmpv rendering inside the main window, under the web UI.

use cnida_core::models::{ExternalSubtitle, PlaybackPlan};
use libmpv2::{Mpv, MpvInitializer};

use crate::controls::{Chapter, Track, TrackKind};
pub use crate::controls::{PlayerAction, PlayerState};

/// Why the player refused something.
pub type Error = libmpv2::Error;

/// Describes a track from the metadata mpv exposes.
pub fn track_label(
    id: i64,
    title: Option<&str>,
    language: Option<&str>,
    codec: Option<&str>,
) -> String {
    let parts: Vec<&str> = [title, language, codec]
        .into_iter()
        .flatten()
        .filter(|part: &&str| !part.is_empty())
        .collect();
    if parts.is_empty() {
        format!("Track {id}")
    } else {
        parts.join(" · ")
    }
}

/// Keeps a requested position inside what the player accepts.
pub fn clamp_seek(seconds: f64) -> f64 {
    if seconds.is_finite() {
        seconds.max(0.0)
    } else {
        0.0
    }
}

/// Keeps a requested volume inside 0 to 100.
pub fn clamp_volume(volume: f64) -> f64 {
    if volume.is_finite() {
        volume.clamp(0.0, 100.0)
    } else {
        100.0
    }
}

fn track_field(index: i64, name: &str) -> String {
    format!("track-list/{index}/{name}")
}

/// The embedded player.
pub struct Player {
    mpv: Mpv,
}

impl Player {
    /// Creates a player that renders into the native window `window_handle`.
    pub fn new(window_handle: i64) -> Result<Player, libmpv2::Error> {
        let mpv: Mpv = Mpv::with_initializer(|init: MpvInitializer| -> libmpv2::Result<()> {
            init.set_option("wid", window_handle)?;
            // The web UI owns every control and all input.
            init.set_option("osc", false)?;
            init.set_option("input-default-bindings", false)?;
            init.set_option("input-vo-keyboard", false)?;
            init.set_option("input-cursor", false)?;
            init.set_option("cursor-autohide", "no")?;
            // Only play what Cnida hands over: no scripts, no config, no URL resolvers.
            init.set_option("config", false)?;
            init.set_option("load-scripts", false)?;
            init.set_option("ytdl", false)?;
            init.set_option("sub-auto", "no")?;
            init.set_option("idle", "yes")?;
            init.set_option("force-window", "no")?;
            // Stay on the last frame so the end is observable before unloading.
            init.set_option("keep-open", "yes")?;
            init.set_option("hwdec", "auto-safe")?;
            init.set_option("volume-max", 100_i64)?;
            // Keep subtitles above the control bar of the web UI.
            init.set_option("sub-margin-y", 90_i64)?;
            Ok(())
        })?;
        Ok(Player { mpv })
    }

    /// Starts playing `plan`. `auth_header` is sent with every request for the stream.
    pub fn load(&self, plan: &PlaybackPlan, auth_header: &str) -> Result<(), libmpv2::Error> {
        self.mpv.set_property("http-header-fields", auth_header)?;
        self.mpv
            .set_property("start", format!("{:.3}", plan.start_seconds).as_str())?;
        self.mpv.set_property("pause", false)?;
        // A speed chosen for the previous file does not carry over.
        self.mpv.set_property("speed", 1.0)?;
        self.mpv.command("loadfile", &[&plan.stream_url])
    }

    /// Attaches subtitle files to the loaded file, without selecting them.
    pub fn add_subtitles(&self, subtitles: &[ExternalSubtitle]) {
        for subtitle in subtitles {
            let language: &str = subtitle.language.as_deref().unwrap_or("");
            let arguments: [&str; 4] = [&subtitle.url, "auto", &subtitle.title, language];
            if let Err(error) = self.mpv.command("sub-add", &arguments) {
                eprintln!("cnida: cannot load subtitle {}: {error}", subtitle.title);
            }
        }
    }

    /// Applies a user action.
    pub fn apply(&self, action: PlayerAction) -> Result<(), libmpv2::Error> {
        match action {
            PlayerAction::TogglePause => {
                let paused: bool = self.mpv.get_property("pause")?;
                self.mpv.set_property("pause", !paused)
            }
            PlayerAction::Seek { seconds } => {
                let target: String = format!("{:.3}", clamp_seek(seconds));
                self.mpv.command("seek", &[&target, "absolute"])
            }
            PlayerAction::SetVolume { volume } => {
                self.mpv.set_property("volume", clamp_volume(volume))
            }
            PlayerAction::ToggleMute => {
                let muted: bool = self.mpv.get_property("mute")?;
                self.mpv.set_property("mute", !muted)
            }
            PlayerAction::SetSpeed { speed } => self.mpv.set_property("speed", clamp_speed(speed)),
            PlayerAction::SetSubScale { scale } => self
                .mpv
                .set_property("sub-scale", clamp_setting(scale, 0.5, 3.0, 1.0)),
            PlayerAction::SetSubDelay { seconds } => self
                .mpv
                .set_property("sub-delay", clamp_setting(seconds, -60.0, 60.0, 0.0)),
            PlayerAction::SetSubPos { position } => self.mpv.set_property(
                "sub-pos",
                clamp_setting(position, 0.0, 100.0, 100.0).round() as i64,
            ),
            PlayerAction::SelectAudio { id } => self.mpv.set_property("aid", id),
            PlayerAction::SelectSubtitle { id: Some(id) } => self.mpv.set_property("sid", id),
            PlayerAction::SelectSubtitle { id: None } => self.mpv.set_property("sid", "no"),
        }
    }

    /// Freezes the picture on the current frame.
    pub fn pause(&self) {
        if let Err(error) = self.mpv.set_property("pause", true) {
            eprintln!("cnida: cannot pause the player: {error}");
        }
    }

    /// Unloads the current file and removes the video surface.
    pub fn stop(&self) {
        if let Err(error) = self.mpv.command("stop", &[]) {
            eprintln!("cnida: cannot stop the player: {error}");
        }
    }

    /// Reads the current state. Properties that do not exist yet read as zero or false.
    pub fn state(&self, title: &str) -> PlayerState {
        PlayerState {
            title: title.to_owned(),
            position: self.number("time-pos"),
            duration: self.number("duration"),
            paused: self.flag("pause"),
            buffering: self.flag("paused-for-cache") || self.flag("seeking"),
            volume: self.number("volume"),
            muted: self.flag("mute"),
            speed: self.number("speed"),
            sub_scale: self.number("sub-scale"),
            sub_delay: self.number("sub-delay"),
            sub_pos: self.number("sub-pos"),
            chapters: self.chapters(),
            ended: self.flag("eof-reached"),
            idle: self.flag("idle-active"),
            tracks: self.tracks(),
        }
    }

    fn chapters(&self) -> Vec<Chapter> {
        let count: i64 = self.mpv.get_property("chapter-list/count").unwrap_or(0);
        (0..count)
            .filter_map(|index: i64| -> Option<Chapter> {
                let time: f64 = self
                    .mpv
                    .get_property(&format!("chapter-list/{index}/time"))
                    .ok()?;
                let title: Option<String> = self
                    .mpv
                    .get_property(&format!("chapter-list/{index}/title"))
                    .ok();
                Some(Chapter {
                    title: title.unwrap_or_default(),
                    time,
                })
            })
            .collect()
    }

    fn tracks(&self) -> Vec<Track> {
        let count: i64 = self.mpv.get_property("track-list/count").unwrap_or(0);
        (0..count)
            .filter_map(|index: i64| -> Option<Track> {
                let kind: TrackKind = match self.track_text(index, "type")?.as_str() {
                    "audio" => TrackKind::Audio,
                    "sub" => TrackKind::Subtitle,
                    _ => return None,
                };
                let id: i64 = self.mpv.get_property(&track_field(index, "id")).ok()?;
                Some(Track {
                    id,
                    kind,
                    label: track_label(
                        id,
                        self.track_text(index, "title").as_deref(),
                        self.track_text(index, "lang").as_deref(),
                        self.track_text(index, "codec").as_deref(),
                    ),
                    lang: self.track_text(index, "lang"),
                    selected: self.flag(&track_field(index, "selected")),
                })
            })
            .collect()
    }

    fn track_text(&self, index: i64, name: &str) -> Option<String> {
        self.mpv.get_property(&track_field(index, name)).ok()
    }

    fn number(&self, name: &str) -> f64 {
        self.mpv.get_property(name).unwrap_or(0.0)
    }

    fn flag(&self, name: &str) -> bool {
        self.mpv.get_property(name).unwrap_or(false)
    }
}

/// Keeps a requested subtitle setting inside `low` to `high`; nonsense becomes `fallback`.
pub fn clamp_setting(value: f64, low: f64, high: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value.clamp(low, high)
    } else {
        fallback
    }
}

/// Keeps a requested playback speed inside 0.25 to 3 times.
pub fn clamp_speed(speed: f64) -> f64 {
    if speed.is_finite() {
        speed.clamp(0.25, 3.0)
    } else {
        1.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_use_what_is_known() {
        assert_eq!(
            track_label(1, Some("Commentary"), Some("eng"), Some("ac3")),
            "Commentary · eng · ac3"
        );
        assert_eq!(track_label(2, None, Some("fre"), None), "fre");
        assert_eq!(track_label(3, Some(""), None, None), "Track 3");
    }

    #[test]
    fn seek_and_volume_are_clamped() {
        assert_eq!(clamp_seek(-5.0), 0.0);
        assert_eq!(clamp_seek(f64::NAN), 0.0);
        assert_eq!(clamp_seek(42.5), 42.5);
        assert_eq!(clamp_volume(250.0), 100.0);
        assert_eq!(clamp_volume(-1.0), 0.0);
        assert_eq!(clamp_volume(f64::NAN), 100.0);
        assert_eq!(clamp_speed(10.0), 3.0);
        assert_eq!(clamp_speed(0.0), 0.25);
        assert_eq!(clamp_speed(f64::NAN), 1.0);
        assert_eq!(clamp_setting(9.0, 0.5, 3.0, 1.0), 3.0);
        assert_eq!(clamp_setting(f64::INFINITY, -60.0, 60.0, 0.0), 0.0);
    }
}
