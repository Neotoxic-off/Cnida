//! Playback lifecycle: watches the player, feeds the UI, keeps the server informed.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use gellyfin_core::models::PlaybackPlan;
use gellyfin_core::{PlaybackEvent, Session};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::MutexGuard;

use crate::discord::Activity;
use crate::player::PlayerState;
use crate::state::{ActivePlayback, AppState, StopReason, StopSignal};

const TICK: Duration = Duration::from_millis(250);
/// The server gets a progress report every 10 seconds.
const TICKS_PER_REPORT: u32 = 40;
/// How long a file may take to start loading before playback counts as failed.
const TICKS_BEFORE_IDLE_IS_FAILURE: u32 = 8;
/// Nothing at exit may hold the window open longer than this.
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(4);

/// Sent to the UI when a playback is over.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlaybackClosed {
    item_id: String,
    error: Option<String>,
    /// Whether the end of the file was reached, as opposed to being stopped.
    ended: bool,
}

/// Decides whether the watch loop must end, and whether that is a failure.
fn outcome(state: &PlayerState, tick: u32, loaded: bool, stop_requested: bool) -> Option<bool> {
    let failed: bool = state.idle && !loaded && tick >= TICKS_BEFORE_IDLE_IS_FAILURE;
    let unloaded: bool = state.idle && loaded;
    (stop_requested || state.ended || failed || unloaded).then_some(failed)
}

/// What Discord should show for `plan` in the player state `state` at Unix time `now`.
fn activity(plan: &PlaybackPlan, state: &PlayerState, now: i64, watched_hours: u64) -> Activity {
    let start_unix: i64 = now - state.position as i64;
    Activity {
        title: plan.headline.clone(),
        detail: plan.detail.clone(),
        // Over plain http the poster URL would hand the server's address to Discord.
        image_url: plan
            .poster_url
            .clone()
            .filter(|url: &String| -> bool { url.starts_with("https://") }),
        paused: state.paused,
        watched_hours: (watched_hours > 0).then_some(watched_hours),
        start_unix,
        end_unix: start_unix + state.duration as i64,
    }
}

fn unix_now() -> i64 {
    let elapsed: Duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX)
}

/// Watches one playback until it ends, then unloads the player and tells the server.
pub async fn run(app: AppHandle, session: Session, plan: PlaybackPlan, stop: Arc<StopSignal>) {
    let state: State<'_, AppState> = app.state::<AppState>();
    report(
        &session,
        PlaybackEvent::Started,
        &plan,
        plan.start_seconds,
        false,
    )
    .await;

    let mut position: f64 = plan.start_seconds;
    let mut loaded: bool = false;
    let mut tick: u32 = 0;
    let mut shown: Option<Activity> = None;
    let (failed, ended): (bool, bool) = loop {
        tokio::time::sleep(TICK).await;
        tick += 1;
        let player_state: PlayerState = state.player.state(&plan.title);
        if player_state.duration > 0.0 {
            position = player_state.position;
            if !loaded {
                loaded = true;
                state.player.add_subtitles(&plan.external_subtitles);
            }
            let watched_hours: u64 = state.watched_hours.load(Ordering::Relaxed);
            let current: Activity = activity(&plan, &player_state, unix_now(), watched_hours);
            if !state.discord_enabled.load(Ordering::Relaxed) {
                // Turned off in the settings, possibly while playing.
                if shown.take().is_some() {
                    state.discord.set(None);
                }
            } else if current.differs_visibly_from(shown.as_ref()) {
                state.discord.set(Some(current.clone()));
                shown = Some(current);
            }
        }
        if let Some(failed) = outcome(&player_state, tick, loaded, stop.requested().is_some()) {
            break (failed, player_state.ended);
        }
        if tick.is_multiple_of(TICKS_PER_REPORT) {
            let paused: bool = player_state.paused;
            report(&session, PlaybackEvent::Progress, &plan, position, paused).await;
        }
        emit(&app, "player-state", &player_state);
    };

    // Keep the last frame on screen until the server knows: unloading first would leave the
    // window see-through while the report is on its way.
    state.player.pause();
    state.discord.set(None);
    report(&session, PlaybackEvent::Stopped, &plan, position, false).await;
    state.player.stop();
    let closed: PlaybackClosed = PlaybackClosed {
        item_id: plan.item_id,
        error: failed.then(|| "The player could not open this media.".to_owned()),
        ended,
    };
    // A replaced playback must not close the player the UI already opened for its successor.
    if stop.requested() != Some(StopReason::Replaced) {
        emit(&app, "player-closed", &closed);
    }
}

fn emit<T: Serialize + Clone>(app: &AppHandle, event: &str, payload: &T) {
    if let Err(error) = app.emit(event, payload) {
        eprintln!("gellyfin: cannot send {event} to the UI: {error}");
    }
}

/// Progress reports are best effort: a lost one must never interrupt playback.
async fn report(
    session: &Session,
    event: PlaybackEvent,
    plan: &PlaybackPlan,
    position: f64,
    paused: bool,
) {
    if let Err(error) = session.report_playback(event, plan, position, paused).await {
        eprintln!("gellyfin: playback report {event:?} failed: {error}");
    }
}

/// Ends the playback held in `slot`, if any, and waits until the server was told.
pub async fn stop(slot: &mut MutexGuard<'_, Option<ActivePlayback>>, reason: StopReason) {
    if let Some(active) = slot.take() {
        active.stop.request(reason);
        if let Err(error) = active.task.await {
            eprintln!("gellyfin: playback task failed: {error}");
        }
    }
}

/// Ends the playback in progress, if any.
pub async fn stop_active(state: &AppState) {
    // Counted before taking the lock, so a play still fetching its plan sees it and gives up.
    state.stop_requests.fetch_add(1, Ordering::Relaxed);
    stop(&mut state.playback.lock().await, StopReason::Stopped).await;
}

/// Ends playback before the app exits. The session stays valid for the next launch.
pub async fn shut_down(app: &AppHandle) {
    let state: State<'_, AppState> = app.state::<AppState>();
    if tokio::time::timeout(SHUTDOWN_TIMEOUT, stop_active(&state))
        .await
        .is_err()
    {
        eprintln!("gellyfin: stopping playback timed out");
    }
}

async fn end_session(state: &AppState) {
    // Forgotten first: a play arriving meanwhile finds no session instead of a dying token.
    let session: Option<Session> = state.session.write().await.take();
    stop_active(state).await;
    state.watched_hours.store(0, Ordering::Relaxed);
    if let Some(session) = session {
        if let Err(error) = session.logout().await {
            eprintln!("gellyfin: logout failed: {error}");
        }
    }
}

/// Stops playback, revokes the access token and forgets the session.
pub async fn sign_out(app: &AppHandle) {
    let state: State<'_, AppState> = app.state::<AppState>();
    if tokio::time::timeout(SHUTDOWN_TIMEOUT, end_session(&state))
        .await
        .is_err()
    {
        eprintln!("gellyfin: sign-out timed out");
        // The token could not be revoked in time; at least drop it from memory.
        state.session.write().await.take();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn player_state(idle: bool, ended: bool) -> PlayerState {
        PlayerState {
            title: String::new(),
            position: 0.0,
            duration: 0.0,
            paused: false,
            buffering: false,
            volume: 100.0,
            muted: false,
            speed: 1.0,
            sub_scale: 1.0,
            sub_delay: 0.0,
            sub_pos: 100.0,
            chapters: Vec::new(),
            ended,
            idle,
            tracks: Vec::new(),
        }
    }

    #[test]
    fn keeps_running_while_loading_or_playing() {
        assert_eq!(outcome(&player_state(true, false), 1, false, false), None);
        assert_eq!(outcome(&player_state(false, false), 500, true, false), None);
    }

    #[test]
    fn ends_normally_on_stop_end_or_unload() {
        assert_eq!(
            outcome(&player_state(false, false), 3, true, true),
            Some(false)
        );
        assert_eq!(
            outcome(&player_state(false, true), 3, true, false),
            Some(false)
        );
        assert_eq!(
            outcome(&player_state(true, false), 3, true, false),
            Some(false)
        );
    }

    fn plan_with_poster(poster_url: Option<&str>) -> PlaybackPlan {
        PlaybackPlan {
            item_id: "i".to_owned(),
            media_source_id: "m".to_owned(),
            play_session_id: "p".to_owned(),
            stream_url: "u".to_owned(),
            external_subtitles: Vec::new(),
            start_seconds: 0.0,
            title: "Lost · S1:E2 · Pilot".to_owned(),
            headline: "Lost".to_owned(),
            detail: Some("S1:E2 · Pilot".to_owned()),
            poster_url: poster_url.map(str::to_owned),
            previous_id: None,
            next_id: None,
            segments: Vec::new(),
            audio_only: false,
        }
    }

    #[test]
    fn activity_shares_an_https_poster() {
        let plan: PlaybackPlan =
            plan_with_poster(Some("https://media.example/Items/i/Images/Primary"));
        let shown: Activity = activity(&plan, &player_state(false, false), 0, 0);
        assert_eq!(
            shown.image_url.as_deref(),
            Some("https://media.example/Items/i/Images/Primary")
        );
    }

    #[test]
    fn activity_hides_an_http_poster() {
        let plan: PlaybackPlan =
            plan_with_poster(Some("http://192.168.1.10:8096/Items/i/Images/Primary"));
        let shown: Activity = activity(&plan, &player_state(false, false), 0, 0);
        assert_eq!(shown.image_url, None);
    }

    #[test]
    fn activity_clock_follows_position_and_duration() {
        let plan: PlaybackPlan = plan_with_poster(None);
        let mut state: PlayerState = player_state(false, false);
        state.position = 600.9;
        state.duration = 2520.0;
        let shown: Activity = activity(&plan, &state, 10_000, 1234);
        assert_eq!(shown.watched_hours, Some(1234));
        assert_eq!(activity(&plan, &state, 10_000, 0).watched_hours, None);
        assert_eq!((shown.start_unix, shown.end_unix), (9_400, 11_920));
        assert_eq!(shown.title, "Lost");
        assert_eq!(shown.detail.as_deref(), Some("S1:E2 · Pilot"));
        assert!(!shown.paused);
    }

    #[test]
    fn never_loading_is_a_failure() {
        let tick: u32 = TICKS_BEFORE_IDLE_IS_FAILURE;
        assert_eq!(
            outcome(&player_state(true, false), tick, false, false),
            Some(true)
        );
    }
}
