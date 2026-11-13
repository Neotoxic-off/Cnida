//! Build script: links libmpv and, on Windows, places its DLL next to the executable.

use std::error::Error;
use std::path::{Path, PathBuf};
use std::{env, fs};

const DLL: &str = "libmpv-2.dll";

fn main() -> Result<(), Box<dyn Error>> {
    // Windows links the vendored libmpv; Linux and macOS link the one installed on the system.
    if env::var("CARGO_CFG_TARGET_OS")? == "windows" {
        vendored_mpv()?;
    }

    // The UI is compiled TypeScript; without it the window would be blank.
    let ui_dir: PathBuf = PathBuf::from(env::var("CARGO_MANIFEST_DIR")?).join("../ui/static");
    println!("cargo:rerun-if-changed={}", ui_dir.display());
    if !ui_dir.join("js/main.js").is_file() {
        return Err("the UI is not built: run `npm install` and `npm run build` in ui/".into());
    }

    tauri_build::build();
    Ok(())
}

fn vendored_mpv() -> Result<(), Box<dyn Error>> {
    let mpv_dir: PathBuf = PathBuf::from(env::var("CARGO_MANIFEST_DIR")?).join("../vendor/mpv");
    println!("cargo:rustc-link-search=native={}", mpv_dir.display());
    println!("cargo:rerun-if-changed={}", mpv_dir.join(DLL).display());

    // OUT_DIR is somewhere under target/<profile>/build/, how deep depends on the Cargo
    // version; the exe lives in target/<profile>.
    // shortcut: assumes build files and the exe share a target directory; if Cargo's
    // `build-dir` is ever set apart, pass the exe directory in explicitly.
    let out_dir: PathBuf = PathBuf::from(env::var("OUT_DIR")?);
    let profile_dir: &Path = out_dir
        .ancestors()
        .find(|path: &&Path| path.file_name().is_some_and(|name| name == "build"))
        .and_then(Path::parent)
        .ok_or("unexpected OUT_DIR layout")?;
    let source: PathBuf = mpv_dir.join(DLL);
    let target: PathBuf = profile_dir.join(DLL);
    let up_to_date: bool = match (fs::metadata(&source), fs::metadata(&target)) {
        (Ok(source), Ok(target)) => source.len() == target.len(),
        _ => false,
    };
    if !up_to_date {
        fs::copy(&source, &target)
            .map_err(|error| format!("cannot copy {}: {error}", source.display()))?;
    }
    Ok(())
}
