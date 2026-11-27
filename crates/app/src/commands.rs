//! The commands the UI can call. Each one is a thin, typed bridge to the core or the player.

use std::fmt::Display;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use cnida_core::models::{
    ItemsPage, LibraryFilters, LibraryQuery, MediaItem, PlaybackPlan, QuickConnect, Segment,
    SessionInfo, UserData, WatchStats,
};
use cnida_core::{ApiError, SavedSession, Server, Session};
#[cfg(desktop)]
use serde::Deserialize;
use serde::Serialize;
use tauri::async_runtime::JoinHandle;
#[cfg(desktop)]
use tauri::WebviewWindow;
use tauri::{AppHandle, State};
use tokio::sync::MutexGuard;

use crate::playback;
#[cfg(mobile)]
use crate::player::PlayerState;
use crate::player::{self, PlayerAction};
use crate::state::{ActivePlayback, AppState, StopReason, StopSignal};
use crate::storage;

/// Errors cross to the UI as display text.
type CommandResult<T> = Result<T, String>;

const PAGE_SIZE: u32 = 60;

fn text(error: impl Display) -> String {
    error.to_string()
}

async fn session(state: &AppState) -> CommandResult<Session> {
    let session: Option<Session> = state.session.read().await.clone();
    session.ok_or_else(|| "You are not signed in.".to_owned())
}

/// Checks a server address and remembers the server for [`login`].
#[tauri::command]
pub async fn connect(state: State<'_, AppState>, address: String) -> CommandResult<String> {
    let server: Server = Server::connect(&address, state.device.clone())
        .await
        .map_err(text)?;
    let name: String = server.name().to_owned();
    *state.server.lock().await = Some(server);
    Ok(name)
}

/// Signs in to the connected server.
#[tauri::command]
pub async fn login(
    state: State<'_, AppState>,
    user_name: String,
    password: String,
) -> CommandResult<SessionInfo> {
    let server: Option<Server> = state.server.lock().await.clone();
    let server: Server = server.ok_or_else(|| "Connect to a server first.".to_owned())?;
    let session: Session = server.login(&user_name, &password).await.map_err(text)?;
    Ok(adopt(&state, session, true).await)
}

/// Makes `session` the one in use. With `remember`, it also becomes the first saved account.
async fn adopt(state: &AppState, session: Session, remember: bool) -> SessionInfo {
    let info: SessionInfo = session.info().clone();
    if remember {
        storage::remember(storage::ACCOUNT, session.to_saved());
    }
    playback::stop_active(state).await;
    *state.session.write().await = Some(session);
    info
}

/// Asks the connected server for a Quick Connect code, to approve on another device.
#[tauri::command]
pub async fn quick_connect_start(state: State<'_, AppState>) -> CommandResult<String> {
    let server: Option<Server> = state.server.lock().await.clone();
    let server: Server = server.ok_or_else(|| "Connect to a server first.".to_owned())?;
    let pending: QuickConnect =
        server
            .quick_connect_start()
            .await
            .map_err(|error: ApiError| -> String {
                match error {
                    ApiError::Unauthorized => {
                        "Quick Connect is turned off on this server.".to_owned()
                    }
                    other => text(other),
                }
            })?;
    let code: String = pending.code.clone();
    *state.quick_connect.lock().await = Some(pending);
    Ok(code)
}

/// Checks whether the Quick Connect code was approved; signs in once it is.
#[tauri::command]
pub async fn quick_connect_poll(state: State<'_, AppState>) -> CommandResult<Option<SessionInfo>> {
    let server: Option<Server> = state.server.lock().await.clone();
    let pending: Option<QuickConnect> = state.quick_connect.lock().await.clone();
    let (Some(server), Some(pending)) = (server, pending) else {
        return Err("Ask for a Quick Connect code first.".to_owned());
    };
    match server.quick_connect_finish(&pending).await.map_err(text)? {
        Some(session) => {
            state.quick_connect.lock().await.take();
            Ok(Some(adopt(&state, session, true).await))
        }
        None => Ok(None),
    }
}

/// Signs in with the first saved account, if its server still accepts it.
async fn restore_first(state: &AppState) -> CommandResult<Option<SessionInfo>> {
    let mut saved: Vec<SavedSession> = storage::load_all(storage::ACCOUNT);
    if saved.is_empty() {
        return Ok(None);
    }
    let first: SavedSession = saved.remove(0);
    match Session::restore(first, state.device.clone()).await {
        Ok(session) => Ok(Some(adopt(state, session, false).await)),
        Err(ApiError::Unauthorized) => {
            // The token was revoked: that account is dead, ask for the password again.
            storage::save_all(storage::ACCOUNT, &saved);
            Ok(None)
        }
        // Server unreachable: keep the account for the next try.
        Err(error) => Err(text(error)),
    }
}

/// Signs in again with the account used last, if the server still accepts it.
#[tauri::command]
pub async fn restore_session(state: State<'_, AppState>) -> CommandResult<Option<SessionInfo>> {
    restore_first(&state).await
}

/// A saved account, as listed in the settings.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInfo {
    server_name: String,
    user_name: String,
}

/// The saved accounts; the first one is the account in use.
#[tauri::command]
pub async fn accounts() -> CommandResult<Vec<AccountInfo>> {
    Ok(storage::load_all(storage::ACCOUNT)
        .into_iter()
        .map(|saved: SavedSession| -> AccountInfo {
            AccountInfo {
                server_name: saved.server_name,
                user_name: saved.user_name,
            }
        })
        .collect())
}

/// Switches to the saved account at `index` of [`accounts`]. The account left behind
/// stays signed in on its server, ready to switch back to.
#[tauri::command]
pub async fn switch_account(
    state: State<'_, AppState>,
    index: usize,
) -> CommandResult<SessionInfo> {
    let mut saved: Vec<SavedSession> = storage::load_all(storage::ACCOUNT);
    if index == 0 || index >= saved.len() {
        return Err("This account is no longer saved.".to_owned());
    }
    let chosen: SavedSession = saved.remove(index);
    let session: Session = Session::restore(chosen, state.device.clone())
        .await
        .map_err(text)?;
    Ok(adopt(&state, session, true).await)
}

/// Stops playback, signs out and forgets the account in use. When another account is
/// saved, it takes over and is returned.
#[tauri::command]
pub async fn logout(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<Option<SessionInfo>> {
    playback::sign_out(&app).await;
    let mut saved: Vec<SavedSession> = storage::load_all(storage::ACCOUNT);
    if !saved.is_empty() {
        saved.remove(0);
    }
    storage::save_all(storage::ACCOUNT, &saved);
    // An account that cannot take over right now is not a failed sign-out.
    Ok(restore_first(&state).await.unwrap_or(None))
}

/// Shows or hides what is playing on Discord.
#[tauri::command]
pub async fn set_discord_enabled(state: State<'_, AppState>, enabled: bool) -> CommandResult<()> {
    state.discord_enabled.store(enabled, Ordering::Relaxed);
    Ok(())
}

/// Opens a web link in the browser of the user.
#[tauri::command]
pub async fn open_url(url: String) -> CommandResult<()> {
    // The link comes from server metadata: only plain https, and never through a shell.
    let safe: bool = url.starts_with("https://")
        && url.len() <= 2048
        && !url
            .chars()
            .any(|c: char| c.is_control() || c.is_whitespace() || c == '"');
    if !safe {
        return Err("This link cannot be opened.".to_owned());
    }
    let (program, arguments): (&str, &[&str]) = if cfg!(target_os = "windows") {
        ("rundll32", &["url.dll,FileProtocolHandler"])
    } else if cfg!(target_os = "macos") {
        ("open", &[])
    } else {
        ("xdg-open", &[])
    };
    std::process::Command::new(program)
        .args(arguments)
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(text)
}

/// Lists the libraries.
#[tauri::command]
pub async fn views(state: State<'_, AppState>) -> CommandResult<Vec<MediaItem>> {
    session(&state).await?.views().await.map_err(text)
}

/// Lists one page of a library.
#[tauri::command]
pub async fn library_items(
    state: State<'_, AppState>,
    library_id: String,
    query: LibraryQuery,
    start_index: u32,
) -> CommandResult<ItemsPage> {
    session(&state)
        .await?
        .library_items(&library_id, &query, start_index, PAGE_SIZE)
        .await
        .map_err(text)
}

/// Lists what a library can be filtered by.
#[tauri::command]
pub async fn library_filters(
    state: State<'_, AppState>,
    library_id: String,
) -> CommandResult<LibraryFilters> {
    let session: Session = session(&state).await?;
    session.library_filters(&library_id).await.map_err(text)
}

/// Lists what a collection or an album contains.
#[tauri::command]
pub async fn children(
    state: State<'_, AppState>,
    parent_id: String,
) -> CommandResult<Vec<MediaItem>> {
    session(&state)
        .await?
        .children(&parent_id)
        .await
        .map_err(text)
}

/// Lists the entries of a playlist.
#[tauri::command]
pub async fn playlist_items(
    state: State<'_, AppState>,
    playlist_id: String,
) -> CommandResult<Vec<MediaItem>> {
    let session: Session = session(&state).await?;
    session.playlist_items(&playlist_id).await.map_err(text)
}

/// Picks playable items under a library, a show or a collection, in random order.
#[tauri::command]
pub async fn shuffled(
    state: State<'_, AppState>,
    parent_id: String,
) -> CommandResult<Vec<MediaItem>> {
    session(&state)
        .await?
        .shuffled(&parent_id)
        .await
        .map_err(text)
}

/// Lists what a person worked on.
#[tauri::command]
pub async fn person_items(
    state: State<'_, AppState>,
    person_id: String,
) -> CommandResult<Vec<MediaItem>> {
    let session: Session = session(&state).await?;
    session.person_items(&person_id).await.map_err(text)
}

/// Lists the trailers stored on the server for an item.
#[tauri::command]
pub async fn local_trailers(
    state: State<'_, AppState>,
    item_id: String,
) -> CommandResult<Vec<MediaItem>> {
    let session: Session = session(&state).await?;
    session.local_trailers(&item_id).await.map_err(text)
}

/// Loads one item.
#[tauri::command]
pub async fn item(state: State<'_, AppState>, item_id: String) -> CommandResult<MediaItem> {
    session(&state).await?.item(&item_id).await.map_err(text)
}

/// Lists items that resemble an item.
#[tauri::command]
pub async fn similar(state: State<'_, AppState>, item_id: String) -> CommandResult<Vec<MediaItem>> {
    session(&state).await?.similar(&item_id).await.map_err(text)
}

/// Lists the seasons of a show.
#[tauri::command]
pub async fn seasons(
    state: State<'_, AppState>,
    series_id: String,
) -> CommandResult<Vec<MediaItem>> {
    session(&state)
        .await?
        .seasons(&series_id)
        .await
        .map_err(text)
}

/// Lists the episodes of a season.
#[tauri::command]
pub async fn episodes(
    state: State<'_, AppState>,
    series_id: String,
    season_id: String,
) -> CommandResult<Vec<MediaItem>> {
    session(&state)
        .await?
        .episodes(&series_id, &season_id)
        .await
        .map_err(text)
}

/// Lists items in progress.
#[tauri::command]
pub async fn resume_items(state: State<'_, AppState>) -> CommandResult<Vec<MediaItem>> {
    session(&state).await?.resume_items().await.map_err(text)
}

/// Lists the next episodes to watch, of every show or of one.
#[tauri::command]
pub async fn next_up(
    state: State<'_, AppState>,
    series_id: Option<String>,
) -> CommandResult<Vec<MediaItem>> {
    session(&state)
        .await?
        .next_up(series_id.as_deref())
        .await
        .map_err(text)
}

/// Lists recently added items.
#[tauri::command]
pub async fn latest(state: State<'_, AppState>) -> CommandResult<Vec<MediaItem>> {
    session(&state).await?.latest().await.map_err(text)
}

/// Searches by name.
#[tauri::command]
pub async fn search(state: State<'_, AppState>, term: String) -> CommandResult<Vec<MediaItem>> {
    session(&state).await?.search(&term).await.map_err(text)
}

/// Lists favorites.
#[tauri::command]
pub async fn favorites(state: State<'_, AppState>) -> CommandResult<Vec<MediaItem>> {
    session(&state).await?.favorites().await.map_err(text)
}

/// Adds up what the user has watched.
#[tauri::command]
pub async fn watch_stats(state: State<'_, AppState>) -> CommandResult<WatchStats> {
    session(&state).await?.watch_stats().await.map_err(text)
}

/// Marks or unmarks a favorite.
#[tauri::command]
pub async fn set_favorite(
    state: State<'_, AppState>,
    item_id: String,
    favorite: bool,
) -> CommandResult<UserData> {
    session(&state)
        .await?
        .set_favorite(&item_id, favorite)
        .await
        .map_err(text)
}

/// Marks an item watched or unwatched.
#[tauri::command]
pub async fn set_played(
    state: State<'_, AppState>,
    item_id: String,
    played: bool,
) -> CommandResult<UserData> {
    session(&state)
        .await?
        .set_played(&item_id, played)
        .await
        .map_err(text)
}

/// What the UI needs to know about the playback that just started.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    item_id: String,
    previous_id: Option<String>,
    next_id: Option<String>,
    segments: Vec<Segment>,
    audio_only: bool,
    poster_url: Option<String>,
    series_id: Option<String>,
}

/// Starts playing an item, replacing any playback in progress. `None` when a stop came in
/// while the item was loading: the user cancelled, nothing started.
#[tauri::command]
pub async fn play(
    app: AppHandle,
    state: State<'_, AppState>,
    item_id: String,
    resume: bool,
    media_source_id: Option<String>,
) -> CommandResult<Option<NowPlaying>> {
    let stops_at_request: u64 = state.stop_requests.load(Ordering::Relaxed);
    let session: Session = session(&state).await?;
    let _starting: MutexGuard<'_, ()> = state.starting.lock().await;
    // Fetched without the playback lock, so a stop does not wait for a slow server.
    let fetched: Result<PlaybackPlan, ApiError> = session
        .playback_plan(&item_id, resume, media_source_id.as_deref())
        .await;
    let mut slot: MutexGuard<'_, Option<ActivePlayback>> = state.playback.lock().await;
    // A stop came in while the plan was loading: this play must not start.
    if state.stop_requests.load(Ordering::Relaxed) != stops_at_request {
        return Ok(None);
    }
    playback::stop(&mut slot, StopReason::Replaced).await;
    let plan: PlaybackPlan = fetched.map_err(text)?;
    let now_playing: NowPlaying = NowPlaying {
        item_id: plan.item_id.clone(),
        previous_id: plan.previous_id.clone(),
        next_id: plan.next_id.clone(),
        segments: plan.segments.clone(),
        audio_only: plan.audio_only,
        poster_url: plan.poster_url.clone(),
        series_id: plan.series_id.clone(),
    };
    state
        .player
        .load(&plan, &session.player_header())
        .map_err(text)?;
    let stop: Arc<StopSignal> = Arc::new(StopSignal::default());
    let task: JoinHandle<()> =
        tauri::async_runtime::spawn(playback::run(app, session, plan, Arc::clone(&stop)));
    *slot = Some(ActivePlayback { stop, task });
    Ok(Some(now_playing))
}

/// Applies a control action to the player.
#[tauri::command]
pub async fn player_command(state: State<'_, AppState>, action: PlayerAction) -> CommandResult<()> {
    state
        .player
        .apply(action)
        .map_err(|error: player::Error| -> String {
            format!("The player refused this action ({error}).")
        })
}

/// Ends the playback in progress.
#[tauri::command]
pub async fn stop_playback(state: State<'_, AppState>) -> CommandResult<()> {
    playback::stop_active(&state).await;
    Ok(())
}

/// Whether the app runs on a phone or tablet, where the UI plays video itself.
#[tauri::command]
pub fn is_mobile() -> bool {
    cfg!(mobile)
}

/// Keeps the state the `<video>` element of the UI reports, for progress and the controls.
#[cfg(mobile)]
#[tauri::command]
pub fn video_state(app_state: State<'_, AppState>, state: PlayerState) {
    app_state.player.report_state(state);
}

/// What the buttons of the in-app title bar can do to the window.
#[cfg(desktop)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WindowAction {
    /// Minimize to the taskbar.
    Minimize,
    /// Maximize, or restore when already maximized.
    ToggleMaximize,
    /// Close; goes through the same sign-out as any other way of closing.
    Close,
}

/// Applies a title bar button.
#[cfg(desktop)]
#[tauri::command]
pub async fn window_action(window: WebviewWindow, action: WindowAction) -> CommandResult<()> {
    match action {
        WindowAction::Minimize => window.minimize(),
        WindowAction::ToggleMaximize if window.is_maximized().map_err(text)? => window.unmaximize(),
        WindowAction::ToggleMaximize => window.maximize(),
        WindowAction::Close => window.close(),
    }
    .map_err(text)
}

/// Enters or leaves fullscreen.
#[cfg(desktop)]
#[tauri::command]
pub async fn set_fullscreen(window: WebviewWindow, fullscreen: bool) -> CommandResult<()> {
    window.set_fullscreen(fullscreen).map_err(text)
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;

    #[test]
    fn window_actions_parse_from_ui_json() {
        let parsed: Vec<WindowAction> =
            serde_json::from_str(r#"["minimize", "toggleMaximize", "close"]"#).unwrap();
        assert_eq!(
            parsed,
            [
                WindowAction::Minimize,
                WindowAction::ToggleMaximize,
                WindowAction::Close
            ]
        );
        assert!(serde_json::from_str::<WindowAction>(r#""destroy""#).is_err());
    }
}
