// Typed bridge to the Rust commands in src-tauri/src/commands.rs.

import type {
  ItemsPage,
  MediaItem,
  PlaybackClosed,
  PlayerAction,
  PlayerState,
  SessionInfo,
  UserData,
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

export function logout(): Promise<void> {
  return invoke<void>("logout");
}

export function views(): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("views");
}

export function libraryItems(libraryId: string, startIndex: number): Promise<ItemsPage> {
  return invoke<ItemsPage>("library_items", { libraryId, startIndex });
}

export function item(itemId: string): Promise<MediaItem> {
  return invoke<MediaItem>("item", { itemId });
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

export function play(itemId: string, resume: boolean): Promise<void> {
  return invoke<void>("play", { itemId, resume });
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
