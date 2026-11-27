//! Cnida's entry crate: the desktop binary and the mobile apps both start [`run`]. The app
//! itself lives in `cnida_app`; this crate only holds what must sit next to tauri.conf.json.

/// Runs the app until it exits.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if let Err(error) = cnida_app::builder().run(tauri::generate_context!()) {
        eprintln!("cnida: {error}");
        std::process::exit(1);
    }
}
