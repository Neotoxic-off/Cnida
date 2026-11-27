//! Cnida's app logic: a Jellyfin client. The entry crate (src-tauri) runs [`builder`].

mod commands;
mod controls;
mod discord;
#[cfg(any(mobile, test))]
mod install_id;
mod playback;
#[cfg(desktop)]
mod player;
#[cfg(mobile)]
#[path = "web_player.rs"]
mod player;
mod state;
mod storage;

use std::error::Error;
use std::sync::atomic::{AtomicBool, AtomicU64};

use cnida_core::Device;
#[cfg(desktop)]
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
#[cfg(desktop)]
use tauri::WebviewWindow;
use tauri::{App, AppHandle, Manager, Window, WindowEvent};
use tokio::sync::{Mutex, RwLock};

use crate::discord::Discord;
use crate::player::Player;
use crate::state::AppState;

/// The native window id that libmpv's `wid` option expects on this platform.
#[cfg(desktop)]
fn native_window_id(window: &WebviewWindow) -> Result<i64, Box<dyn Error>> {
    match window.window_handle()?.as_raw() {
        RawWindowHandle::Win32(handle) => Ok(handle.hwnd.get() as i64),
        RawWindowHandle::Xlib(handle) => Ok(handle.window as i64),
        RawWindowHandle::Xcb(handle) => Ok(i64::from(handle.window.get())),
        RawWindowHandle::AppKit(handle) => Ok(handle.ns_view.as_ptr() as i64),
        _ => Err("the player cannot draw into this kind of window".into()),
    }
}

/// The embedded player and the device it plays on.
#[cfg(desktop)]
fn player(app: &App, device: Device) -> Result<(Player, Device), Box<dyn Error>> {
    let window: WebviewWindow = app
        .get_webview_window("main")
        .ok_or("the main window is missing")?;
    // The player draws into the native window; the transparent web UI sits on top of it.
    let window_handle: i64 = native_window_id(&window)?;
    Ok((Player::new(window_handle)?, device))
}

/// The `<video>` player of the UI, and a device that asks for streams a web view plays. The
/// device id is drawn once per install: phones have no host name to derive it from.
#[cfg(mobile)]
fn player(app: &App, device: Device) -> Result<(Player, Device), Box<dyn Error>> {
    let id: String = match app.path().app_data_dir() {
        Ok(dir) => install_id::load_or_create(&dir)?,
        Err(error) => {
            eprintln!(
                "cnida: no app data directory ({error}); this session uses a fresh device id"
            );
            install_id::fresh()?
        }
    };
    Ok((
        Player::new(app.handle().clone()),
        device.with_id(id).with_web_player(),
    ))
}

/// What the server lists this device as: the PC's name, or the phone's system.
fn device_name() -> String {
    if cfg!(target_os = "android") {
        "Android".to_owned()
    } else if cfg!(target_os = "ios") {
        "iOS".to_owned()
    } else {
        std::env::var("COMPUTERNAME").unwrap_or_default()
    }
}

fn setup(app: &mut App) -> Result<(), Box<dyn Error>> {
    let (player, device): (Player, Device) = player(app, Device::from_host_name(&device_name()))?;
    app.manage(AppState {
        device,
        player,
        discord: Discord::start(),
        server: Mutex::new(None),
        session: RwLock::new(None),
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
            eprintln!("cnida: cannot hide the window: {error}");
        }
        let app: AppHandle = window.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            playback::shut_down(&app).await;
            app.exit(0);
        });
    }
}

/// The app with its setup, window events and commands, ready to run with the entry crate's
/// `tauri::generate_context!()`.
pub fn builder() -> tauri::Builder<tauri::Wry> {
    // libmpv can only embed into an X11 window: under Wayland, run through XWayland.
    #[cfg(target_os = "linux")]
    std::env::set_var("GDK_BACKEND", "x11");
    tauri::Builder::default()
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
            commands::is_mobile,
            #[cfg(mobile)]
            commands::video_state,
            #[cfg(desktop)]
            commands::set_fullscreen,
            #[cfg(desktop)]
            commands::window_action,
        ])
}
