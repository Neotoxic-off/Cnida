//! Gellyfin: a Jellyfin client for Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod discord;
mod playback;
mod player;
mod state;
mod storage;

use std::error::Error;
use std::sync::atomic::{AtomicBool, AtomicU64};

use gellyfin_core::Device;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use tauri::{App, AppHandle, Manager, WebviewWindow, Window, WindowEvent};
use tokio::sync::{Mutex, RwLock};

use crate::discord::Discord;
use crate::player::Player;
use crate::state::AppState;

/// The native window id that libmpv's `wid` option expects on this platform.
fn native_window_id(window: &WebviewWindow) -> Result<i64, Box<dyn Error>> {
    match window.window_handle()?.as_raw() {
        RawWindowHandle::Win32(handle) => Ok(handle.hwnd.get() as i64),
        RawWindowHandle::Xlib(handle) => Ok(handle.window as i64),
        RawWindowHandle::Xcb(handle) => Ok(i64::from(handle.window.get())),
        RawWindowHandle::AppKit(handle) => Ok(handle.ns_view.as_ptr() as i64),
        _ => Err("the player cannot draw into this kind of window".into()),
    }
}

fn setup(app: &mut App) -> Result<(), Box<dyn Error>> {
    let window: WebviewWindow = app
        .get_webview_window("main")
        .ok_or("the main window is missing")?;
    // The player draws into the native window; the transparent web UI sits on top of it.
    let window_handle: i64 = native_window_id(&window)?;
    let host_name: String = std::env::var("COMPUTERNAME").unwrap_or_default();
    app.manage(AppState {
        device: Device::from_host_name(&host_name),
        player: Player::new(window_handle)?,
        discord: Discord::start(),
        server: Mutex::new(None),
        session: RwLock::new(None),
        watched_hours: AtomicU64::new(0),
        playback: Mutex::new(None),
        starting: Mutex::new(()),
        stop_requests: AtomicU64::new(0),
        quick_connect: Mutex::new(None),
        // Off until the user opts in: presence shows friends what is being watched.
        discord_enabled: AtomicBool::new(false),
    });
    Ok(())
}

/// Closing the window first tells the server that playback stopped. The session itself is
/// kept for the next launch; only "Sign out" ends it.
fn on_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        if let Err(error) = window.hide() {
            eprintln!("gellyfin: cannot hide the window: {error}");
        }
        let app: AppHandle = window.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            playback::shut_down(&app).await;
            app.exit(0);
        });
    }
}

fn main() {
    // libmpv can only embed into an X11 window: under Wayland, run through XWayland.
    #[cfg(target_os = "linux")]
    std::env::set_var("GDK_BACKEND", "x11");
    let result: tauri::Result<()> = tauri::Builder::default()
        .setup(setup)
        .on_window_event(on_window_event)
        .invoke_handler(tauri::generate_handler![
            commands::connect,
            commands::login,
            commands::quick_connect_start,
            commands::quick_connect_poll,
            commands::accounts,
            commands::switch_account,
            commands::set_discord_enabled,
            commands::open_url,
            commands::library_filters,
            commands::children,
            commands::playlist_items,
            commands::shuffled,
            commands::person_items,
            commands::local_trailers,
            commands::restore_session,
            commands::logout,
            commands::views,
            commands::library_items,
            commands::item,
            commands::similar,
            commands::seasons,
            commands::episodes,
            commands::resume_items,
            commands::next_up,
            commands::latest,
            commands::search,
            commands::favorites,
            commands::watch_stats,
            commands::set_favorite,
            commands::set_played,
            commands::play,
            commands::player_command,
            commands::stop_playback,
            commands::set_fullscreen,
            commands::window_action,
        ])
        .run(tauri::generate_context!());
    if let Err(error) = result {
        eprintln!("gellyfin: {error}");
        std::process::exit(1);
    }
}
