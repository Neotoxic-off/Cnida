// Mirrors of the Rust types in crates/core/src/models.rs and src-tauri/src/player.rs.

export type ItemKind =
  | "Movie"
  | "Series"
  | "Season"
  | "Episode"
  | "Video"
  | "CollectionFolder"
  | "Other";

export interface UserData {
  readonly playbackPositionTicks: number;
  readonly played: boolean;
  readonly isFavorite: boolean;
  readonly playedPercentage: number | null;
}

export interface MediaItem {
  readonly id: string;
  readonly name: string;
  readonly kind: ItemKind;
  readonly overview: string | null;
  readonly productionYear: number | null;
  readonly runTimeTicks: number | null;
  readonly seriesName: string | null;
  readonly seriesId: string | null;
  readonly seasonId: string | null;
  readonly indexNumber: number | null;
  readonly parentIndexNumber: number | null;
  readonly collectionType: string | null;
  readonly communityRating: number | null;
  readonly officialRating: string | null;
  readonly imageTags: Readonly<Record<string, string>>;
  readonly backdropImageTags: readonly string[];
  readonly genres: readonly string[];
  readonly taglines: readonly string[];
  readonly userData: UserData;
}

export interface ItemsPage {
  readonly items: readonly MediaItem[];
  readonly totalRecordCount: number;
}

export interface SessionInfo {
  readonly serverUrl: string;
  readonly serverName: string;
  readonly userName: string;
}

export interface GenreStat {
  readonly name: string;
  readonly count: number;
  readonly ticks: number;
}

export interface WatchStats {
  readonly movieCount: number;
  readonly episodeCount: number;
  readonly movieTicks: number;
  readonly episodeTicks: number;
  readonly totalTicks: number;
  readonly genres: readonly GenreStat[];
  readonly longest: readonly MediaItem[];
}

export type TrackKind = "audio" | "subtitle";

export interface Track {
  readonly id: number;
  readonly kind: TrackKind;
  readonly label: string;
  readonly selected: boolean;
}

export interface PlayerState {
  readonly title: string;
  readonly position: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly buffering: boolean;
  readonly volume: number;
  readonly muted: boolean;
  readonly ended: boolean;
  readonly idle: boolean;
  readonly tracks: readonly Track[];
}

export type PlayerAction =
  | { readonly type: "togglePause" }
  | { readonly type: "seek"; readonly seconds: number }
  | { readonly type: "setVolume"; readonly volume: number }
  | { readonly type: "toggleMute" }
  | { readonly type: "selectAudio"; readonly id: number }
  | { readonly type: "selectSubtitle"; readonly id: number | null };

export interface PlaybackClosed {
  readonly itemId: string;
  readonly error: string | null;
}

export type Route =
  | { readonly name: "home" }
  | { readonly name: "favorites" }
  | { readonly name: "stats" }
  | { readonly name: "library"; readonly id: string; readonly title: string }
  | { readonly name: "item"; readonly id: string }
  | { readonly name: "search"; readonly term: string };

export type WindowAction = "minimize" | "toggleMaximize" | "close";

export type CardShape = "poster" | "wide";

/** The item featured at the top of the home page. */
export interface Spotlight {
  readonly item: MediaItem;
  readonly label: string;
}

/** What every view may do. */
export interface AppContext {
  readonly session: SessionInfo;
  navigate(route: Route): void;
  play(itemId: string, resume: boolean): void;
  notify(message: string): void;
  /** Watch state changed: pages kept for instant back navigation are stale. */
  invalidate(): void;
}
