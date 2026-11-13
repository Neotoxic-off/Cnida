//! The commands the UI can call. Each one is a thin, typed bridge to the core or the player.

use std::fmt::Display;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use gellyfin_core::models::{
    ItemsPage, MediaItem, PlaybackPlan, SessionInfo, UserData, WatchStats,
};
use gellyfin_core::{ApiError, Server, Session};
use serde::Deserialize;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, State, WebviewWindow};
use tokio::sync::MutexGuard;

use crate::playback;
use crate::player::PlayerAction;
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
    let info: SessionInfo = session.info().clone();
    storage::save(storage::ACCOUNT, &session.to_saved());
    *state.session.write().await = Some(session);
    Ok(info)
}

/// Signs in again with the session saved at the last login, if the server still accepts it.
#[tauri::command]
pub async fn restore_session(state: State<'_, AppState>) -> CommandResult<Option<SessionInfo>> {
    let Some(saved) = storage::load(storage::ACCOUNT) else {
        return Ok(None);
    };
    match Session::restore(saved, state.device.clone()).await {
        Ok(session) => {
            let info: SessionInfo = session.info().clone();
            *state.session.write().await = Some(session);
            Ok(Some(info))
        }
        Err(ApiError::Unauthorized) => {
            // The token was revoked: the saved session is dead, ask for the password again.
            storage::clear(storage::ACCOUNT);
            Ok(None)
        }
        // Server unreachable: keep the session for the next try.
        Err(error) => Err(text(error)),
    }
}

/// Stops playback, signs out and forgets the saved session.
#[tauri::command]
pub async fn logout(app: AppHandle) -> CommandResult<()> {
    playback::sign_out(&app).await;
    storage::clear(storage::ACCOUNT);
    Ok(())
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
    start_index: u32,
) -> CommandResult<ItemsPage> {
    session(&state)
        .await?
        .library_items(&library_id, start_index, PAGE_SIZE)
        .await
        .map_err(text)
}

/// Loads one item.
#[tauri::command]
pub async fn item(state: State<'_, AppState>, item_id: String) -> CommandResult<MediaItem> {
    session(&state).await?.item(&item_id).await.map_err(text)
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

/// Lists the next episodes to watch.
#[tauri::command]
pub async fn next_up(state: State<'_, AppState>) -> CommandResult<Vec<MediaItem>> {
    session(&state).await?.next_up().await.map_err(text)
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

/// Adds up what the user has watched, and remembers the total for Rich Presence.
#[tauri::command]
pub async fn watch_stats(state: State<'_, AppState>) -> CommandResult<WatchStats> {
    let stats: WatchStats = session(&state).await?.watch_stats().await.map_err(text)?;
    state
        .watched_hours
        .store(stats.total_hours(), Ordering::Relaxed);
    Ok(stats)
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

/// Starts playing an item, replacing any playback in progress.
#[tauri::command]
pub async fn play(
    app: AppHandle,
    state: State<'_, AppState>,
    item_id: String,
    resume: bool,
) -> CommandResult<()> {
    let session: Session = session(&state).await?;
    let mut slot: MutexGuard<'_, Option<ActivePlayback>> = state.playback.lock().await;
    playback::stop(&mut slot, StopReason::Replaced).await;
    let plan: PlaybackPlan = session
        .playback_plan(&item_id, resume)
        .await
        .map_err(text)?;
    state
        .player
        .load(&plan, &session.player_header())
        .map_err(text)?;
    let stop: Arc<StopSignal> = Arc::new(StopSignal::default());
    let task: JoinHandle<()> =
        tauri::async_runtime::spawn(playback::run(app, session, plan, Arc::clone(&stop)));
    *slot = Some(ActivePlayback { stop, task });
    Ok(())
}

/// Applies a control action to the player.
#[tauri::command]
pub async fn player_command(state: State<'_, AppState>, action: PlayerAction) -> CommandResult<()> {
    state
        .player
        .apply(action)
        .map_err(|error: libmpv2::Error| -> String {
            format!("The player refused this action ({error}).")
        })
}

/// Ends the playback in progress.
#[tauri::command]
pub async fn stop_playback(state: State<'_, AppState>) -> CommandResult<()> {
    playback::stop(&mut state.playback.lock().await, StopReason::Stopped).await;
    Ok(())
}

/// What the buttons of the in-app title bar can do to the window.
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
#[tauri::command]
pub async fn set_fullscreen(window: WebviewWindow, fullscreen: bool) -> CommandResult<()> {
    window.set_fullscreen(fullscreen).map_err(text)
}

#[cfg(test)]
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
