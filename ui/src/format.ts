// Pure presentation logic. No DOM, no I/O: everything here is unit tested.

import type { CardShape, Chapter, MediaItem, Person, Route, Segment, Spotlight, Track, TrackKind } from "./types.ts";

const TICKS_PER_SECOND: number = 10_000_000;
/** Library types Cnida does not play (no books, photos or live TV). */
const HIDDEN_LIBRARIES: readonly string[] = ["books", "photos", "livetv"];
/** Codes video files use for the same language. */
const LANGUAGE_CODES: readonly (readonly string[])[] = [
  ["eng", "en"],
  ["fre", "fra", "fr"],
  ["ger", "deu", "de"],
  ["spa", "es"],
  ["ita", "it"],
  ["por", "pt"],
  ["jpn", "ja"],
  ["kor", "ko"],
  ["chi", "zho", "zh"],
  ["rus", "ru"],
];

export function ticksToSeconds(ticks: number): number {
  return ticks / TICKS_PER_SECOND;
}

/** `75` → `1:15`, `3725` → `1:02:05`. Bad input reads as zero. */
export function formatClock(seconds: number): string {
  const total: number = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hours: number = Math.floor(total / 3600);
  const minutes: number = Math.floor((total % 3600) / 60);
  const rest: string = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** Duration in ticks → `1h 57m` or `42m`; `null` when unknown. */
export function formatRuntime(ticks: number | null): string | null {
  if (ticks === null || ticks <= 0) {
    return null;
  }
  const minutes: number = Math.max(1, Math.round(ticksToSeconds(ticks) / 60));
  const hours: number = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

/** `S1:E2` for episodes with known numbers. */
export function episodeCode(item: MediaItem): string | null {
  if (item.kind !== "Episode" || item.indexNumber === null) {
    return null;
  }
  return item.parentIndexNumber === null
    ? `E${item.indexNumber}`
    : `S${item.parentIndexNumber}:E${item.indexNumber}`;
}

/** Episodes and seasons are known by their show: "Season 17" alone says nothing. */
function belongsToShow(item: MediaItem): boolean {
  return (item.kind === "Episode" || item.kind === "Season") && item.seriesName !== null;
}

export function cardTitle(item: MediaItem): string {
  return belongsToShow(item) && item.seriesName !== null ? item.seriesName : item.name;
}

export function cardSubtitle(item: MediaItem): string {
  if (item.kind === "Episode") {
    const code: string | null = episodeCode(item);
    return code === null ? item.name : `${code} · ${item.name}`;
  }
  if (belongsToShow(item)) {
    return item.name;
  }
  if (item.kind === "MusicAlbum" || item.kind === "Audio") {
    return item.albumArtist ?? "";
  }
  return item.productionYear === null ? "" : String(item.productionYear);
}

/** What a screen reader says for a card: its title, subtitle and how far it was watched. */
export function cardLabel(item: MediaItem): string {
  const percent: number = Math.round(progressPercent(item));
  const state: string = item.userData.played ? "watched" : percent > 0 ? `${percent}% watched` : "";
  return [cardTitle(item), cardSubtitle(item), state].filter((part: string): boolean => part !== "").join(", ");
}

/** How much of the item was watched, 0 to 100. */
export function progressPercent(item: MediaItem): number {
  const fromServer: number | null = item.userData.playedPercentage;
  const runtime: number | null = item.runTimeTicks;
  const computed: number =
    runtime !== null && runtime > 0 ? (item.userData.playbackPositionTicks / runtime) * 100 : 0;
  const percent: number = fromServer ?? computed;
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
}

export function canResume(item: MediaItem): boolean {
  return item.userData.playbackPositionTicks > 0;
}

export function isPlayable(item: MediaItem): boolean {
  return item.kind === "Movie" || item.kind === "Episode" || item.kind === "Video" || item.kind === "Audio";
}

/** Which season tab a show opens on: the one holding `seasonId`, else the first. */
export function seasonIndex(seasons: readonly MediaItem[], seasonId: string | null): number {
  return Math.max(0, seasons.findIndex((season: MediaItem): boolean => season.id === seasonId));
}

export function isShownLibrary(view: MediaItem): boolean {
  return view.collectionType === null || !HIDDEN_LIBRARIES.includes(view.collectionType);
}

/** URL of an item's image, or `null` when it has none. Wide cards prefer the backdrop. */
export function imageUrl(
  serverUrl: string,
  item: MediaItem,
  shape: CardShape,
  width: number,
): string | null {
  const backdrop: string | undefined = item.backdropImageTags[0];
  const primary: string | undefined = item.imageTags["Primary"];
  const useBackdrop: boolean = backdrop !== undefined && (shape === "wide" || primary === undefined);
  const tag: string | undefined = useBackdrop ? backdrop : primary;
  if (tag === undefined) {
    // A season or an episode without a picture of its own wears its show's poster.
    return item.seriesId === null
      ? null
      : `${serverUrl}/Items/${encodeURIComponent(item.seriesId)}/Images/Primary?fillWidth=${width}&quality=90`;
  }
  const type: string = useBackdrop ? "Backdrop" : "Primary";
  const id: string = encodeURIComponent(item.id);
  return `${serverUrl}/Items/${id}/Images/${type}?fillWidth=${width}&quality=90&tag=${encodeURIComponent(tag)}`;
}

export function tracksOfKind(tracks: readonly Track[], kind: TrackKind): readonly Track[] {
  return tracks.filter((track: Track): boolean => track.kind === kind);
}

/** Changes whenever the set of tracks or the selection changes. */
export function trackSignature(tracks: readonly Track[]): string {
  return tracks
    .map((track: Track): string => `${track.kind}:${track.id}:${track.selected}:${track.label}`)
    .join("|");
}

export function errorMessage(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  return error instanceof Error ? error.message : "Something went wrong.";
}

/** Image width in device pixels: sharp on dense screens, never more than twice the layout size. */
export function imageWidth(layoutWidth: number, pixelRatio: number): number {
  const ratio: number = Number.isFinite(pixelRatio) ? Math.min(2, Math.max(1, pixelRatio)) : 1;
  return Math.round(layoutWidth * ratio);
}

/** Identifies a page for the navigation cache. */
export function routeKey(route: Route): string {
  switch (route.name) {
    case "home":
    case "favorites":
    case "stats":
    case "settings":
      return route.name;
    case "item":
      return route.seasonId === undefined ? `item:${route.id}` : `item:${route.id}:${route.seasonId}`;
    case "library":
    case "person":
      return `${route.name}:${route.id}`;
    case "search":
      return `search:${route.term}`;
  }
}

/** Position in seconds under the pointer, given how far along the seek bar it is (0 to 1). */
export function seekTimeAt(fraction: number, duration: number): number {
  const safe: number = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  return Number.isFinite(duration) && duration > 0 ? safe * duration : 0;
}

/** The item to feature on the home page: something in progress first, else something new. */
export function pickSpotlight(
  resume: readonly MediaItem[],
  recent: readonly MediaItem[],
): Spotlight | null {
  function hasBackdrop(item: MediaItem): boolean {
    return item.backdropImageTags.length > 0;
  }
  const resumed: MediaItem | undefined = resume.find(hasBackdrop);
  if (resumed !== undefined) {
    return { item: resumed, label: "Continue watching" };
  }
  const added: MediaItem | undefined = recent.find(hasBackdrop);
  return added === undefined ? null : { item: added, label: "Recently added" };
}

/** Whole hours in a duration given in ticks. */
export function ticksToHours(ticks: number): number {
  return Number.isFinite(ticks) && ticks > 0 ? Math.floor(ticksToSeconds(ticks) / 3600) : 0;
}

/** `1234` → `1,234`. */
export function formatCount(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** A duration in ticks as days with one decimal: `51.4 days`. */
export function formatDays(ticks: number): string {
  const days: number = Number.isFinite(ticks) && ticks > 0 ? ticksToSeconds(ticks) / 86_400 : 0;
  return `${days.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} days`;
}

/** How large `value` is next to the `largest` value, 0 to 100. */
export function sharePercent(value: number, largest: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(largest) || largest <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, (value / largest) * 100));
}

/** Whether two language codes from video files mean the same language. */
export function sameLanguage(first: string | null, second: string | null): boolean {
  if (first === null || second === null) {
    return false;
  }
  const a: string = first.toLowerCase();
  const b: string = second.toLowerCase();
  return a === b || LANGUAGE_CODES.some((codes: readonly string[]): boolean => codes.includes(a) && codes.includes(b));
}

/** The track to switch to so that `lang` plays; `null` when it already does, or cannot. */
export function trackToSelect(tracks: readonly Track[], kind: TrackKind, lang: string): Track | null {
  if (lang === "") {
    return null;
  }
  const candidates: readonly Track[] = tracksOfKind(tracks, kind);
  const current: Track | undefined = candidates.find((track: Track): boolean => track.selected);
  if (current !== undefined && sameLanguage(current.lang, lang)) {
    return null;
  }
  return candidates.find((track: Track): boolean => sameLanguage(track.lang, lang)) ?? null;
}

/** The intro or credits playing at `position`, unless it is about to end anyway. */
export function activeSegment(segments: readonly Segment[], position: number): Segment | null {
  return (
    segments.find((segment: Segment): boolean => position >= segment.start && position < segment.end - 1) ?? null
  );
}

/** The item before (`-1`) or after (`1`) `itemId` in a play queue. */
export function nextInQueue(queue: readonly string[], itemId: string, step: -1 | 1): string | null {
  const index: number = queue.indexOf(itemId);
  return index < 0 ? null : (queue[index + step] ?? null);
}

/** Index of the chapter playing at `position`; `-1` before the first one. */
export function chapterAt(chapters: readonly Chapter[], position: number): number {
  let current: number = -1;
  chapters.forEach((chapter: Chapter, index: number): void => {
    if (chapter.time <= position) {
      current = index;
    }
  });
  return current;
}

/** URL of the portrait of a person, or `null` when there is none. */
export function personImageUrl(serverUrl: string, person: Person, width: number): string | null {
  if (person.primaryImageTag === null) {
    return null;
  }
  const id: string = encodeURIComponent(person.id);
  const tag: string = encodeURIComponent(person.primaryImageTag);
  return `${serverUrl}/Items/${id}/Images/Primary?fillWidth=${width}&quality=90&tag=${tag}`;
}

/** Whether signing in to `address` sends the password in clear; the app adds http:// when no scheme is typed. */
export function isUnencrypted(address: string): boolean {
  const typed: string = address.trim().toLowerCase();
  return typed !== "" && !typed.startsWith("https://");
}

/** Where a show starts: its first season that is not Specials (season 0), else the first listed. */
export function firstRegularSeason(seasons: readonly MediaItem[]): MediaItem | undefined {
  return seasons.find((season: MediaItem): boolean => season.indexNumber !== 0) ?? seasons[0];
}

/** Where an arrow, Home or End key moves the focus in a list of `count` items; `null` for other keys. */
export function arrowTarget(key: string, index: number, count: number): number | null {
  if (count === 0) {
    return null;
  }
  switch (key) {
    case "ArrowDown":
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowUp":
    case "ArrowLeft":
      // With nothing focused yet, going back starts from the end.
      return index < 0 ? count - 1 : (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
