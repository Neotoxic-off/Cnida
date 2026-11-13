//! Discord Rich Presence: shows what is playing on the user's Discord profile.
//!
//! Speaks Discord's local IPC protocol directly: frames of `opcode: u32 LE`,
//! `length: u32 LE`, JSON payload, over the named pipe `\\.\pipe\discord-ipc-N`.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;

use serde::Serialize;
use serde_json::{json, Value};

/// The Discord application id, set by the project owner. Empty means "no Rich Presence".
const APP_ID_FILE: &str = include_str!("../discord-app-id.txt");

const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;
/// Discord answers with this opcode when it refuses and hangs up (unknown application id).
const OP_CLOSE: u32 = 2;
/// Discord's "Watching" activity type.
const ACTIVITY_WATCHING: u8 = 3;
/// Discord rejects text fields outside 2 to 128 characters.
const TEXT_MIN: usize = 2;
const TEXT_MAX: usize = 128;
/// No legitimate reply is larger; a bigger length means a corrupt stream.
const MAX_REPLY_BYTES: usize = 64 * 1024;
/// A seek moves the start time; smaller differences are clock jitter.
const SEEK_TOLERANCE_SECONDS: i64 = 3;

/// What Discord shows for the current playback.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Activity {
    /// First line: the movie or show.
    pub title: String,
    /// Second line: the episode or year, when known.
    pub detail: Option<String>,
    /// Poster URL, fetched by Discord itself.
    pub image_url: Option<String>,
    /// Whether playback is paused.
    pub paused: bool,
    /// Whole hours the user has watched in total, when known.
    pub watched_hours: Option<u64>,
    /// Unix time at which playback would have started at the current speed.
    pub start_unix: i64,
    /// Unix time at which playback will end.
    pub end_unix: i64,
}

impl Activity {
    /// Whether Discord has to be told again, given what it was last told.
    pub fn differs_visibly_from(&self, last: Option<&Activity>) -> bool {
        match last {
            None => true,
            Some(last) => {
                self.paused != last.paused
                    || self.title != last.title
                    || self.detail != last.detail
                    // While paused the clock is hidden, so its drift does not matter.
                    || (!self.paused
                        && (self.start_unix - last.start_unix).abs() > SEEK_TOLERANCE_SECONDS)
            }
        }
    }
}

/// Reads the application id; `None` unless it looks like a Discord id.
pub fn parse_app_id(raw: &str) -> Option<&str> {
    let id: &str = raw.trim();
    let valid: bool = (15..=22).contains(&id.len()) && id.chars().all(|c: char| c.is_ascii_digit());
    valid.then_some(id)
}

/// Fits a text into Discord's 2 to 128 character limit.
fn fit(text: &str) -> String {
    let mut fitted: String = text.chars().take(TEXT_MAX).collect();
    while fitted.chars().count() < TEXT_MIN {
        fitted.push(' ');
    }
    fitted
}

#[derive(Serialize)]
struct Timestamps {
    start: i64,
    end: i64,
}

#[derive(Serialize)]
struct Assets<'a> {
    large_image: &'a str,
    large_text: String,
}

/// The activity object of Discord's `SET_ACTIVITY` command.
#[derive(Serialize)]
struct ActivityBody<'a> {
    #[serde(rename = "type")]
    kind: u8,
    details: String,
    state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    timestamps: Option<Timestamps>,
    #[serde(skip_serializing_if = "Option::is_none")]
    assets: Option<Assets<'a>>,
}

fn activity_body(activity: &Activity) -> ActivityBody<'_> {
    let parts: Vec<String> = [
        activity.paused.then(|| "Paused".to_owned()),
        activity.detail.clone(),
        activity
            .watched_hours
            .map(|hours: u64| -> String { format!("{hours}h watched") }),
    ]
    .into_iter()
    .flatten()
    .collect();
    let state: String = if parts.is_empty() {
        "Playing".to_owned()
    } else {
        parts.join(" · ")
    };
    ActivityBody {
        kind: ACTIVITY_WATCHING,
        details: fit(&activity.title),
        state: fit(&state),
        // A paused clock would keep counting on Discord's side: hide it.
        timestamps: (!activity.paused).then_some(Timestamps {
            start: activity.start_unix,
            end: activity.end_unix,
        }),
        assets: activity
            .image_url
            .as_deref()
            .map(|image_url: &str| -> Assets<'_> {
                Assets {
                    large_image: image_url,
                    large_text: fit(&activity.title),
                }
            }),
    }
}

/// The `SET_ACTIVITY` command; `None` clears the presence.
fn activity_command(process_id: u32, activity: Option<&Activity>, nonce: u64) -> Value {
    json!({
        "cmd": "SET_ACTIVITY",
        "args": { "pid": process_id, "activity": activity.map(activity_body) },
        "nonce": nonce.to_string(),
    })
}

/// Encodes one IPC frame.
fn encode_frame(opcode: u32, payload: &str) -> io::Result<Vec<u8>> {
    let length: u32 = u32::try_from(payload.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "payload too large"))?;
    let mut frame: Vec<u8> = Vec::with_capacity(8 + payload.len());
    frame.extend_from_slice(&opcode.to_le_bytes());
    frame.extend_from_slice(&length.to_le_bytes());
    frame.extend_from_slice(payload.as_bytes());
    Ok(frame)
}

/// Reads one reply frame, so the pipe never fills up, and fails if Discord refused.
fn read_reply(pipe: &mut impl Read) -> io::Result<String> {
    let mut header: [u8; 8] = [0; 8];
    pipe.read_exact(&mut header)?;
    let length: usize = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if length > MAX_REPLY_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "reply too large",
        ));
    }
    let mut payload: Vec<u8> = vec![0; length];
    pipe.read_exact(&mut payload)?;
    if u32::from_le_bytes([header[0], header[1], header[2], header[3]]) == OP_CLOSE {
        return Err(io::Error::new(
            io::ErrorKind::ConnectionRefused,
            String::from_utf8_lossy(&payload).into_owned(),
        ));
    }
    Ok(String::from_utf8_lossy(&payload).into_owned())
}

/// Sends one frame and returns Discord's answer to it.
fn exchange(pipe: &mut File, opcode: u32, payload: &Value) -> io::Result<String> {
    pipe.write_all(&encode_frame(opcode, &payload.to_string())?)?;
    read_reply(pipe)
}

/// Opens Discord's pipe and introduces this application.
fn connect(app_id: &str) -> io::Result<File> {
    let mut last_error: io::Error =
        io::Error::new(io::ErrorKind::NotFound, "Discord is not running");
    for index in 0..10 {
        let path: String = format!(r"\\.\pipe\discord-ipc-{index}");
        match OpenOptions::new().read(true).write(true).open(path) {
            Ok(mut pipe) => {
                exchange(
                    &mut pipe,
                    OP_HANDSHAKE,
                    &json!({ "v": 1, "client_id": app_id }),
                )?;
                return Ok(pipe);
            }
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

/// Owns the connection. Runs on its own thread: pipe I/O blocks.
fn worker(app_id: &str, updates: Receiver<Option<Activity>>) {
    let mut pipe: Option<File> = None;
    let mut nonce: u64 = 0;
    while let Ok(mut update) = updates.recv() {
        // Only the newest state matters; skip anything queued behind it.
        while let Ok(newer) = updates.try_recv() {
            update = newer;
        }
        if pipe.is_none() {
            // Discord closed or not started yet: retry on each update.
            match connect(app_id) {
                Ok(open) => pipe = Some(open),
                Err(error) => eprintln!("gellyfin: Discord is not reachable: {error}"),
            }
        }
        if let Some(open) = pipe.as_mut() {
            nonce += 1;
            let command: Value = activity_command(std::process::id(), update.as_ref(), nonce);
            match exchange(open, OP_FRAME, &command) {
                Ok(reply) if reply.contains("\"evt\":\"ERROR\"") => {
                    eprintln!("gellyfin: Discord refused the activity: {reply}");
                }
                Ok(_) => eprintln!(
                    "gellyfin: Discord presence sent ({})",
                    command
                        .pointer("/args/activity/details")
                        .unwrap_or(&Value::Null)
                ),
                Err(error) => {
                    eprintln!("gellyfin: lost the connection to Discord: {error}");
                    pipe = None;
                }
            }
        }
    }
}

/// Handle to the Rich Presence worker. Does nothing when no application id is configured.
pub struct Discord {
    updates: Option<Sender<Option<Activity>>>,
}

impl Discord {
    /// Starts the worker if an application id is configured.
    pub fn start() -> Discord {
        let updates: Option<Sender<Option<Activity>>> =
            parse_app_id(APP_ID_FILE).map(|app_id: &'static str| -> Sender<Option<Activity>> {
                let (sender, receiver): (Sender<Option<Activity>>, Receiver<Option<Activity>>) =
                    mpsc::channel();
                thread::spawn(move || worker(app_id, receiver));
                sender
            });
        Discord { updates }
    }

    /// Shows `activity`, or clears the presence with `None`. Never blocks.
    pub fn set(&self, activity: Option<Activity>) {
        if let Some(updates) = &self.updates {
            // The worker only stops when the app does; a failed send has nothing to report.
            let _sent: Result<(), mpsc::SendError<Option<Activity>>> = updates.send(activity);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn activity() -> Activity {
        Activity {
            title: "Lost".to_owned(),
            detail: Some("S1:E2 · Pilot".to_owned()),
            image_url: Some("https://tv.example/Items/s1/Images/Primary".to_owned()),
            paused: false,
            watched_hours: None,
            start_unix: 1_000,
            end_unix: 3_520,
        }
    }

    /// Needs Discord running: `cargo test -p gellyfin -- --ignored live`.
    /// Only says hello; it shows nothing on the profile.
    #[test]
    #[ignore = "needs a running Discord client"]
    fn live_discord_accepts_the_configured_application() {
        let app_id: &str = parse_app_id(APP_ID_FILE).unwrap();
        connect(app_id).unwrap();
    }

    /// Shows a real activity on the profile for a few seconds and prints Discord's answers:
    /// `cargo test -p gellyfin -- --ignored --nocapture live_discord_shows`.
    #[test]
    #[ignore = "needs a running Discord client and shows on the profile"]
    fn live_discord_shows_an_activity() {
        let app_id: &str = parse_app_id(APP_ID_FILE).unwrap();
        let mut pipe: File = connect(app_id).unwrap();
        let now: i64 = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        let probe: Activity = Activity {
            title: "Gellyfin connection test".to_owned(),
            detail: Some("S1:E2 · Pilot".to_owned()),
            image_url: std::env::var("GELLYFIN_PROBE_IMAGE").ok(),
            paused: false,
            watched_hours: Some(1234),
            start_unix: now - 600,
            end_unix: now + 1920,
        };
        let command: Value = activity_command(std::process::id(), Some(&probe), 1);
        println!("SENT {command}");
        println!("REPLY {}", exchange(&mut pipe, OP_FRAME, &command).unwrap());
        std::thread::sleep(std::time::Duration::from_secs(8));
        let clear: Value = activity_command(std::process::id(), None, 2);
        println!("CLEAR {}", exchange(&mut pipe, OP_FRAME, &clear).unwrap());
    }

    #[test]
    fn app_id_must_look_like_a_discord_id() {
        assert_eq!(
            parse_app_id(" 123456789012345678\n"),
            Some("123456789012345678")
        );
        assert_eq!(parse_app_id(""), None);
        assert_eq!(parse_app_id("12345"), None);
        assert_eq!(parse_app_id("12345678901234567x"), None);
        assert_eq!(parse_app_id("# put your id here"), None);
    }

    #[test]
    fn frames_are_little_endian_opcode_length_payload() {
        let frame: Vec<u8> = encode_frame(1, "{}").unwrap();
        assert_eq!(frame, [1, 0, 0, 0, 2, 0, 0, 0, b'{', b'}']);
    }

    #[test]
    fn replies_are_consumed_and_oversized_ones_rejected() {
        let mut stream: &[u8] = &[1, 0, 0, 0, 2, 0, 0, 0, b'{', b'}', 9];
        read_reply(&mut stream).unwrap();
        assert_eq!(stream, [9]);
        let mut huge: &[u8] = &[1, 0, 0, 0, 0xff, 0xff, 0xff, 0x7f];
        assert!(read_reply(&mut huge).is_err());
        let mut answered: &[u8] = &[1, 0, 0, 0, 2, 0, 0, 0, b'{', b'}'];
        assert_eq!(read_reply(&mut answered).unwrap(), "{}");
        let mut truncated: &[u8] = &[1, 0, 0, 0, 5, 0, 0, 0, b'{'];
        assert!(read_reply(&mut truncated).is_err());
        let mut refused: &[u8] = &[2, 0, 0, 0, 2, 0, 0, 0, b'{', b'}'];
        assert_eq!(
            read_reply(&mut refused).unwrap_err().kind(),
            io::ErrorKind::ConnectionRefused
        );
    }

    #[test]
    fn playing_activity_carries_title_clock_and_poster() {
        let command: Value = activity_command(42, Some(&activity()), 7);
        assert_eq!(command["cmd"], "SET_ACTIVITY");
        assert_eq!(command["nonce"], "7");
        assert_eq!(command["args"]["pid"], 42);
        let body: &Value = &command["args"]["activity"];
        assert_eq!(body["type"], 3);
        assert_eq!(body["details"], "Lost");
        assert_eq!(body["state"], "S1:E2 · Pilot");
        assert_eq!(body["timestamps"]["start"], 1_000);
        assert_eq!(body["timestamps"]["end"], 3_520);
        assert_eq!(
            body["assets"]["large_image"],
            "https://tv.example/Items/s1/Images/Primary"
        );
    }

    #[test]
    fn paused_activity_hides_the_clock() {
        let paused: Activity = Activity {
            paused: true,
            image_url: None,
            ..activity()
        };
        let command: Value = activity_command(42, Some(&paused), 1);
        let body: &Value = &command["args"]["activity"];
        assert_eq!(body["state"], "Paused · S1:E2 · Pilot");
        assert!(body.get("timestamps").is_none());
        assert!(body.get("assets").is_none());
        let bare: Activity = Activity {
            detail: None,
            ..paused
        };
        assert_eq!(
            activity_command(1, Some(&bare), 1)["args"]["activity"]["state"],
            "Paused"
        );
    }

    #[test]
    fn watched_hours_join_the_second_line() {
        let proud: Activity = Activity {
            watched_hours: Some(1234),
            ..activity()
        };
        let body: Value = activity_command(1, Some(&proud), 1);
        assert_eq!(
            body["args"]["activity"]["state"],
            "S1:E2 · Pilot · 1234h watched"
        );
        let bare: Activity = Activity {
            detail: None,
            ..proud
        };
        assert_eq!(
            activity_command(1, Some(&bare), 1)["args"]["activity"]["state"],
            "1234h watched"
        );
        let nothing: Activity = Activity {
            detail: None,
            ..activity()
        };
        assert_eq!(
            activity_command(1, Some(&nothing), 1)["args"]["activity"]["state"],
            "Playing"
        );
    }

    #[test]
    fn clearing_sends_no_activity() {
        assert!(activity_command(42, None, 1)["args"]["activity"].is_null());
    }

    #[test]
    fn texts_fit_discord_limits() {
        assert_eq!(fit("M"), "M ");
        assert_eq!(fit(&"é".repeat(300)).chars().count(), 128);
        assert_eq!(fit("Alien"), "Alien");
    }

    #[test]
    fn only_visible_changes_are_sent() {
        let shown: Activity = activity();
        assert!(shown.differs_visibly_from(None));
        assert!(!shown.differs_visibly_from(Some(&shown)));
        let jitter: Activity = Activity {
            start_unix: 1_002,
            ..activity()
        };
        assert!(!jitter.differs_visibly_from(Some(&shown)));
        let seeked: Activity = Activity {
            start_unix: 1_060,
            ..activity()
        };
        assert!(seeked.differs_visibly_from(Some(&shown)));
        let paused: Activity = Activity {
            paused: true,
            start_unix: 2_000,
            ..activity()
        };
        assert!(paused.differs_visibly_from(Some(&shown)));
        let still_paused: Activity = Activity {
            start_unix: 2_500,
            ..paused.clone()
        };
        assert!(!still_paused.differs_visibly_from(Some(&paused)));
    }
}
