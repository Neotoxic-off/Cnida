// Typed bridge to the Rust commands in src-tauri/src/commands.rs.

import type {
  AccountInfo,
  ItemsPage,
  LibraryFilters,
  LibraryQuery,
  NowPlaying,
  MediaItem,
  PlaybackClosed,
  PlayerAction,
  PlayerState,
  SessionInfo,
  UserData,
  VideoAction,
  VideoLoad,
  WatchStats,
  WindowAction,
} from "./types.ts";

interface TauriEvent<T> {
  readonly payload: T;
}

interface TauriGlobal {
  readonly core: {
    invoke<T>(command: string, args?: Readonly<Record<string, unknown>>): Promise<T>;
  };
  readonly event: {
    listen<T>(event: string, handler: (event: TauriEvent<T>) => void): Promise<() => void>;
  };
}

declare global {
  interface Window {
    readonly __TAURI__: TauriGlobal;
  }
}

function invoke<T>(command: string, args?: Readonly<Record<string, unknown>>): Promise<T> {
  return window.__TAURI__.core.invoke<T>(command, args);
}

export function connect(address: string): Promise<string> {
  return invoke<string>("connect", { address });
}

export function login(userName: string, password: string): Promise<SessionInfo> {
  return invoke<SessionInfo>("login", { userName, password });
}

export function restoreSession(): Promise<SessionInfo | null> {
  return invoke<SessionInfo | null>("restore_session");
}

/** Signs out; resolves with the saved account that takes over, if there is one. */
export function logout(): Promise<SessionInfo | null> {
  return invoke<SessionInfo | null>("logout");
}

/** Asks the connected server for a Quick Connect code. */
export function quickConnectStart(): Promise<string> {
  return invoke<string>("quick_connect_start");
}

/** `null` until the Quick Connect code was approved on another device. */
export function quickConnectPoll(): Promise<SessionInfo | null> {
  return invoke<SessionInfo | null>("quick_connect_poll");
}

export function accounts(): Promise<AccountInfo[]> {
  return invoke<AccountInfo[]>("accounts");
}

export function switchAccount(index: number): Promise<SessionInfo> {
  return invoke<SessionInfo>("switch_account", { index });
}

export function setDiscordEnabled(enabled: boolean): Promise<void> {
  return invoke<void>("set_discord_enabled", { enabled });
}

export function openUrl(url: string): Promise<void> {
  return invoke<void>("open_url", { url });
}

export function views(): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("views");
}

export function libraryItems(libraryId: string, query: LibraryQuery, startIndex: number): Promise<ItemsPage> {
  return invoke<ItemsPage>("library_items", { libraryId, query, startIndex });
}

export function libraryFilters(libraryId: string): Promise<LibraryFilters> {
  return invoke<LibraryFilters>("library_filters", { libraryId });
}

export function children(parentId: string): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("children", { parentId });
}

export function playlistItems(playlistId: string): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("playlist_items", { playlistId });
}

export function shuffled(parentId: string): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("shuffled", { parentId });
}

export function personItems(personId: string): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("person_items", { personId });
}

export function localTrailers(itemId: string): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("local_trailers", { itemId });
}

export function item(itemId: string): Promise<MediaItem> {
  return invoke<MediaItem>("item", { itemId });
}

export function similar(itemId: string): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("similar", { itemId });
}

export function seasons(seriesId: string): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("seasons", { seriesId });
}

export function episodes(seriesId: string, seasonId: string): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("episodes", { seriesId, seasonId });
}

export function resumeItems(): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("resume_items");
}

export function nextUp(): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("next_up");
}

export function seriesNextUp(seriesId: string): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("next_up", { seriesId });
}

export function latest(): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("latest");
}

export function search(term: string): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("search", { term });
}

export function favorites(): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("favorites");
}

export function watchStats(): Promise<WatchStats> {
  return invoke<WatchStats>("watch_stats");
}

export function setFavorite(itemId: string, favorite: boolean): Promise<UserData> {
  return invoke<UserData>("set_favorite", { itemId, favorite });
}

export function setPlayed(itemId: string, played: boolean): Promise<UserData> {
  return invoke<UserData>("set_played", { itemId, played });
}

/** Resolves to `null` when a stop came in while the item was loading. */
export function play(itemId: string, resume: boolean, mediaSourceId: string | null): Promise<NowPlaying | null> {
  return invoke<NowPlaying | null>("play", { itemId, resume, mediaSourceId });
}

export function playerCommand(action: PlayerAction): Promise<void> {
  return invoke<void>("player_command", { action });
}

export function stopPlayback(): Promise<void> {
  return invoke<void>("stop_playback");
}

export function setFullscreen(fullscreen: boolean): Promise<void> {
  return invoke<void>("set_fullscreen", { fullscreen });
}

export function isMobile(): Promise<boolean> {
  return invoke<boolean>("is_mobile");
}

/** Mobile only: the state of the `<video>` element, which the backend relays as `player-state`. */
export function videoState(state: PlayerState): Promise<void> {
  return invoke<void>("video_state", { state });
}

export function onVideoLoad(handler: (load: VideoLoad) => void): Promise<() => void> {
  return window.__TAURI__.event.listen<VideoLoad>(
    "video-load",
    (event: TauriEvent<VideoLoad>): void => handler(event.payload),
  );
}

export function onVideoAction(handler: (action: VideoAction) => void): Promise<() => void> {
  return window.__TAURI__.event.listen<VideoAction>(
    "video-action",
    (event: TauriEvent<VideoAction>): void => handler(event.payload),
  );
}

export function windowAction(action: WindowAction): Promise<void> {
  return invoke<void>("window_action", { action });
}

export function onPlayerState(handler: (state: PlayerState) => void): Promise<() => void> {
  return window.__TAURI__.event.listen<PlayerState>(
    "player-state",
    (event: TauriEvent<PlayerState>): void => handler(event.payload),
  );
}

export function onPlayerClosed(handler: (closed: PlaybackClosed) => void): Promise<() => void> {
  return window.__TAURI__.event.listen<PlaybackClosed>(
    "player-closed",
    (event: TauriEvent<PlaybackClosed>): void => handler(event.payload),
  );
}
