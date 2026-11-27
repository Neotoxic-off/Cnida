//! Build script: sets the `desktop` / `mobile` cfg the code uses, as tauri-build does for
//! the entry crate (tauri-build itself needs tauri.conf.json, which lives there).

use std::env;
use std::error::Error;
use std::path::PathBuf;

fn main() -> Result<(), Box<dyn Error>> {
    println!("cargo:rustc-check-cfg=cfg(desktop)");
    println!("cargo:rustc-check-cfg=cfg(mobile)");
    let target_os: String = env::var("CARGO_CFG_TARGET_OS")?;
    let platform: &str = if target_os == "android" || target_os == "ios" {
        "mobile"
    } else {
        "desktop"
    };
    println!("cargo:rustc-cfg={platform}");

    // This crate's test binary links libmpv too; src-tauri's build script copies the DLL.
    if target_os == "windows" {
        let mpv_dir: PathBuf =
            PathBuf::from(env::var("CARGO_MANIFEST_DIR")?).join("../../vendor/mpv");
        println!("cargo:rustc-link-search=native={}", mpv_dir.display());
    }
    Ok(())
}
