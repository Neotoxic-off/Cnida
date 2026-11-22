# Gellyfin

A desktop client for [Jellyfin](https://jellyfin.org), written in Rust. It plays the original
files with libmpv, without transcoding. Needs a Jellyfin server, 10.9 or newer.

![Home](docs/screenshots/home.png)

| Library | Movie |
|---|---|
| ![Library](docs/screenshots/library.png) | ![Movie](docs/screenshots/item.png) |

## Features

- **Browse**: libraries with sort and filters, search, favorites, collections, playlists,
  music albums, cast pages, similar titles, trailers, shuffle.
- **Play**: resume, next episode, skip intro, chapters, speed, audio and subtitle tracks,
  subtitle size and timing, choice of version.
- **Account**: password or Quick Connect, up to five saved accounts, settings page.
- **Extras**: watch statistics, Discord Rich Presence.

## Install

Download the archive for your system from the
[releases](https://github.com/Neotoxic-off/Gellyfin/releases).

- **Windows**: unzip and run `gellyfin.exe`. Keep `libmpv-2.dll` next to it.
- **Linux, macOS**: experimental and untested. They need mpv installed (`libmpv`).

## Build

Needs Rust, Node.js 23.6+ and, on Windows, Visual Studio Build Tools.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\fetch-mpv.ps1   # Windows only, once
cd ui; npm install; npm run build; cd ..
cargo run -p gellyfin --release
```

Check your changes with `cargo test`, `cargo clippy --all-targets`, and in `ui`:
`npm run check` and `npm test`.

Pushing a tag such as `v0.1.0` builds all three systems and publishes a release.

## Good to know

- Your password is never stored. The access token is kept in the credential store of your
  system and removed when you sign out.
- On an `http://` server the password and the token travel unencrypted: use `https://`
  outside your home network.
- Discord Rich Presence is off until you turn it on in the settings. On an `https://`
  server it sends the poster address, which reveals your server, to Discord; on `http://`
  it sends no image. Empty `src-tauri/discord-app-id.txt` and rebuild to remove it. To use your own Discord application, put its id in that file.
