//! A random id per install. Phones have no `COMPUTERNAME`, so without it every phone would
//! be the same device to the server, which may then revoke one phone's token when another
//! signs in.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const FILE: &str = "device-id";
const BYTES: usize = 16;

/// The id saved in `dir`, or a new one saved there. A file error is reported and the new id
/// is used for this session only; only a failing random source is an error.
pub fn load_or_create(dir: &Path) -> Result<String, getrandom::Error> {
    let path: PathBuf = dir.join(FILE);
    match fs::read_to_string(&path) {
        Ok(saved) if is_valid(saved.trim()) => return Ok(saved.trim().to_owned()),
        Ok(_) => eprintln!("cnida: {} is not a device id: replacing it", path.display()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => eprintln!("cnida: cannot read {}: {error}", path.display()),
    }
    let id: String = fresh()?;
    if let Err(error) = fs::create_dir_all(dir).and_then(|()| fs::write(&path, &id)) {
        eprintln!(
            "cnida: cannot save the device id in {}: {error}; this session uses a fresh one",
            path.display()
        );
    }
    Ok(id)
}

/// A new random id, not saved anywhere.
pub fn fresh() -> Result<String, getrandom::Error> {
    let mut bytes: [u8; BYTES] = [0; BYTES];
    getrandom::fill(&mut bytes)?;
    Ok(to_id(&bytes))
}

/// `cnida-` and the bytes in lowercase hex: safe inside the quoted auth header.
fn to_id(bytes: &[u8]) -> String {
    let hex: String = bytes
        .iter()
        .map(|byte: &u8| format!("{byte:02x}"))
        .collect();
    format!("cnida-{hex}")
}

/// Whether a saved file holds an id [`to_id`] made, so a damaged file never reaches the header.
fn is_valid(id: &str) -> bool {
    id.strip_prefix("cnida-").is_some_and(|hex: &str| {
        hex.len() == BYTES * 2
            && hex
                .bytes()
                .all(|byte: u8| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_hex_and_round_trip() -> Result<(), getrandom::Error> {
        assert_eq!(to_id(&[0x00, 0xab, 0x0f]), "cnida-00ab0f");
        let id: String = fresh()?;
        assert!(is_valid(&id), "{id}");
        assert_ne!(id, fresh()?);
        Ok(())
    }

    #[test]
    fn damaged_ids_are_rejected() {
        let good: String = to_id(&[0x5a; BYTES]);
        assert!(is_valid(&good));
        let short: String = format!("cnida-{}", "a".repeat(BYTES * 2 - 1));
        let quoted: String = format!("{good}\"");
        for bad in [
            "",
            "cnida-",
            "cnida-windows",
            &good.to_uppercase(),
            &short,
            &quoted,
        ] {
            assert!(!is_valid(bad), "{bad}");
        }
    }

    #[test]
    fn the_id_is_kept_across_launches() -> Result<(), Box<dyn std::error::Error>> {
        let dir: PathBuf = std::env::temp_dir().join(format!("cnida-install-id-{}", fresh()?));
        let first: String = load_or_create(&dir)?;
        assert_eq!(load_or_create(&dir)?, first);
        fs::write(dir.join(FILE), "garbage")?;
        let replaced: String = load_or_create(&dir)?;
        assert!(is_valid(&replaced) && replaced != first);
        fs::remove_dir_all(&dir)?;
        Ok(())
    }
}
