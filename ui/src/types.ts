// Mirrors of the Rust types in crates/core/src/models.rs and src-tauri/src/player.rs.

export type ItemKind =
  | "Movie"
  | "Series"
  | "Season"
  | "Episode"
  | "Video"
  | "CollectionFolder"
  | "BoxSet"
  | "Playlist"
  | "MusicAlbum"
  | "Audio"
  | "Other";

export interface Person {
  readonly id: string;
  readonly name: string;
  readonly role: string | null;
  readonly kind: string | null;
  readonly primaryImageTag: string | null;
}

export interface SourceInfo {
  readonly id: string;
  readonly name: string;
}

export interface Trailer {
  readonly url: string;
}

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
  readonly people: readonly Person[];
  readonly mediaSources: readonly SourceInfo[];
  readonly remoteTrailers: readonly Trailer[];
  readonly localTrailerCount: number | null;
  readonly albumArtist: string | null;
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
  readonly lang: string | null;
  readonly selected: boolean;
}

export interface Chapter {
  readonly title: string;
  readonly time: number;
}

export interface Segment {
  readonly kind: "intro" | "outro" | "other";
  readonly start: number;
  readonly end: number;
}

/** What the player knows about the playback that just started. */
export interface NowPlaying {
  readonly itemId: string;
  readonly previousId: string | null;
  readonly nextId: string | null;
  readonly segments: readonly Segment[];
  readonly audioOnly: boolean;
  readonly posterUrl: string | null;
  /** The show an episode belongs to; `null` for a movie or music. */
  readonly seriesId: string | null;
}

export interface AccountInfo {
  readonly serverName: string;
  readonly userName: string;
}

export interface LibraryFilters {
  readonly genres: readonly string[];
  readonly years: readonly number[];
}

export interface PlayOptions {
  /** The list the item is part of: playback goes on with what follows it. */
  readonly queue?: readonly string[] | undefined;
  /** Which version of the item to play, when it has several. */
  readonly sourceId?: string | undefined;
}

export interface PlayerState {
  readonly title: string;
  readonly position: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly buffering: boolean;
  readonly volume: number;
  readonly muted: boolean;
  readonly speed: number;
  readonly subScale: number;
  readonly subDelay: number;
  readonly subPos: number;
  readonly chapters: readonly Chapter[];
  readonly ended: boolean;
  readonly idle: boolean;
  readonly tracks: readonly Track[];
}

export type PlayerAction =
  | { readonly type: "togglePause" }
  | { readonly type: "seek"; readonly seconds: number }
  | { readonly type: "setVolume"; readonly volume: number }
  | { readonly type: "toggleMute" }
  | { readonly type: "setSpeed"; readonly speed: number }
  | { readonly type: "setSubScale"; readonly scale: number }
  | { readonly type: "setSubDelay"; readonly seconds: number }
  | { readonly type: "setSubPos"; readonly position: number }
  | { readonly type: "selectAudio"; readonly id: number }
  | { readonly type: "selectSubtitle"; readonly id: number | null };

/** Mobile only: what the `<video>` element plays, sent by the backend after `play`. */
export interface VideoLoad {
  readonly url: string;
  readonly startSeconds: number;
  readonly hls: boolean;
  readonly subtitles: readonly VideoSubtitle[];
}

export interface VideoSubtitle {
  readonly url: string;
  readonly title: string;
  readonly language: string | null;
}

/** Mobile only: what the backend asks the `<video>` element to do. */
export type VideoAction = PlayerAction | { readonly type: "pause" } | { readonly type: "stop" };

export interface PlaybackClosed {
  readonly itemId: string;
  readonly error: string | null;
  /** Whether the file played to its end, as opposed to being stopped. */
  readonly ended: boolean;
}

export type Route =
  | { readonly name: "home" }
  | { readonly name: "favorites" }
  | { readonly name: "stats" }
  | { readonly name: "library"; readonly id: string; readonly title: string }
  /** `seasonId`: the season tab a show page opens on, when a season was picked. */
  | { readonly name: "item"; readonly id: string; readonly seasonId?: string }
  | { readonly name: "search"; readonly term: string }
  | { readonly name: "person"; readonly id: string; readonly title: string }
  | { readonly name: "settings" };

export type LibrarySort = "name" | "added" | "released" | "rating";

/** How a library page is ordered and filtered. */
export interface LibraryQuery {
  readonly sort: LibrarySort;
  readonly unwatched: boolean;
  readonly genre: string | null;
  readonly year: number | null;
  readonly minRating: number | null;
}

export type WindowAction = "minimize" | "toggleMaximize" | "close";

export type CardShape = "poster" | "wide";

/** The item featured at the top of the home page. */
export interface Spotlight {
  readonly item: MediaItem;
  readonly label: string;
}

/** What every view may do. */
/** How a message reads: a failure, or a plain notice. */
export type NoticeKind = "error" | "info";

export interface AppContext {
  readonly session: SessionInfo;
  navigate(route: Route): void;
  play(itemId: string, resume: boolean, options?: PlayOptions): void;
  /** Shows the sign-in page to add an account next to the current one. */
  addAccount(): void;
  /** Switches to the saved account at `index` of the account list. */
  switchAccount(index: number): void;
  /** Signs out of the account in use. */
  signOut(): void;
  /** Shows a short message; `info` for a notice that is not a failure. */
  notify(message: string, kind?: NoticeKind): void;
  /** Watch state changed: pages kept for instant back navigation are stale. */
  invalidate(): void;
}
