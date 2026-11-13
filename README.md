# Gellyfin

A Jellyfin client for Windows, written in Rust. Because good media servers gel.

Gellyfin talks to an existing Jellyfin server (10.9 or newer). It plays the original files
with libmpv, inside its own window, with no transcoding.

## Features

- Sign in to a server; browse libraries, movies, shows, seasons and episodes.
- Play with the embedded player: pause, seek, volume, fullscreen, audio and subtitle
  tracks (embedded and external).
- Resume where you stopped; watch progress and watched state are synced with the server.
- Search and favorites.
- Watch statistics: total hours watched, movies and episodes, top genres, longest movies.
- Discord Rich Presence: title, progress, poster and your total hours watched.

Not included: music, books, photos, live TV, transcoding, offline downloads.

The window has no native frame: the app draws its own title bar (back, forward, window
buttons), a sidebar with the libraries, and the player on top of the video.

## Layout

| Path          | What                                                                     |
|---------------|--------------------------------------------------------------------------|
| `crates/core` | Typed Jellyfin API client and playback planning. No UI, no player.       |
| `src-tauri`   | The desktop app: window, embedded libmpv player, commands for the UI.    |
| `ui`          | The web UI in strict TypeScript, no framework. Compiled to `ui/static/js`. |
| `vendor/mpv`  | libmpv, fetched by `scripts/fetch-mpv.ps1`. Not in git.                  |

The UI bundles the Geist typefaces (SIL Open Font License) in `ui/static/fonts`.

## Build

Needs Rust (MSVC), Node.js 23.6+, Visual Studio Build Tools, WebView2 (part of Windows 11).

```powershell
powershell -ExecutionPolicy Bypass -File scripts\fetch-mpv.ps1   # once
cd ui; npm install; npm run build; cd ..
cargo run -p gellyfin --release
```

The app is `target\release\gellyfin.exe`. It needs `libmpv-2.dll` next to it; the build
puts it there.

## Discord Rich Presence

Rich Presence needs a Discord application id in `src-tauri/discord-app-id.txt`; with an
empty file it is off. To use your own:

1. Create an application at <https://discord.com/developers/applications>. Its name is what
   Discord shows ("Watching <name>").
2. Paste its Application ID (digits only) into `src-tauri/discord-app-id.txt`.
3. Rebuild.

While something plays and Discord is running, your profile shows the title, the episode,
your total hours watched, the elapsed and remaining time, and the poster. Discord downloads the poster itself, so the
address of your Jellyfin server is sent to Discord and visible to people who can see your
activity. Delete the content of the file and rebuild to turn it off.

## Check

```powershell
cargo test                       # API client against a fake server, player and playback logic
cargo clippy --all-targets
cd ui; npm run check; npm test   # strict type check and UI logic tests
```

## Security

- Signing in saves the server address, the user name and the access token in the Windows
  Credential Manager (encrypted by Windows for your account), so the next launch signs in
  by itself. The password is never stored. "Sign out" revokes the token on the server and
  removes the saved session.
- The UI never sees the token. The player sends it in a header, never in a URL.
- Identifiers from the UI are validated before they reach a URL path.
- The UI runs under a strict content security policy and can call only Gellyfin's own commands.
- `http://` servers are allowed (the Jellyfin default on a home network). On such a
  connection the password and the token travel unencrypted; use `https://` outside your LAN.
