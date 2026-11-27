import assert from "node:assert/strict";
import { test } from "node:test";

import {
  arrowTarget,
  canResume,
  cardLabel,
  cardSubtitle,
  cardTitle,
  episodeCode,
  errorMessage,
  firstRegularSeason,
  formatClock,
  formatCount,
  formatDays,
  formatRuntime,
  imageUrl,
  imageWidth,
  isPlayable,
  isUnencrypted,
  isShownLibrary,
  pickSpotlight,
  progressPercent,
  routeKey,
  seasonIndex,
  seekTimeAt,
  sharePercent,
  ticksToHours,
  trackSignature,
  activeSegment,
  chapterAt,
  nextInQueue,
  sameLanguage,
  tracksOfKind,
  trackToSelect,
} from "./format.ts";
import type { MediaItem, Track } from "./types.ts";

function item(overrides: Partial<MediaItem>): MediaItem {
  return {
    id: "i1",
    name: "Alien",
    kind: "Movie",
    overview: null,
    productionYear: 1979,
    runTimeTicks: 70_200_000_000,
    seriesName: null,
    seriesId: null,
    seasonId: null,
    indexNumber: null,
    parentIndexNumber: null,
    collectionType: null,
    communityRating: null,
    officialRating: null,
    imageTags: { Primary: "p1" },
    backdropImageTags: ["b1"],
    genres: [],
    taglines: [],
    userData: { playbackPositionTicks: 0, played: false, isFavorite: false, playedPercentage: null },
    people: [],
    mediaSources: [],
    remoteTrailers: [],
    localTrailerCount: null,
    albumArtist: null,
    ...overrides,
  };
}

const episode: MediaItem = item({
  kind: "Episode",
  name: "Pilot",
  seriesName: "Lost",
  parentIndexNumber: 1,
  indexNumber: 2,
});

const twoSeasons: MediaItem[] = [item({ id: "se1", kind: "Season" }), item({ id: "se2", kind: "Season" })];

test("seasonIndex opens the season of the next episode", (): void => {
  assert.equal(seasonIndex(twoSeasons, "se2"), 1);
});

test("seasonIndex opens the first season when the season is gone", (): void => {
  assert.equal(seasonIndex(twoSeasons, "gone"), 0);
});

test("seasonIndex opens the first season when nothing is next up", (): void => {
  assert.equal(seasonIndex(twoSeasons, null), 0);
});

test("seasonIndex of a show without seasons is 0", (): void => {
  assert.equal(seasonIndex([], "se1"), 0);
});

test("formatClock", (): void => {
  assert.equal(formatClock(0), "0:00");
  assert.equal(formatClock(75), "1:15");
  assert.equal(formatClock(3725.9), "1:02:05");
  assert.equal(formatClock(-4), "0:00");
  assert.equal(formatClock(Number.NaN), "0:00");
});

test("formatRuntime", (): void => {
  assert.equal(formatRuntime(70_200_000_000), "1h 57m");
  assert.equal(formatRuntime(25_200_000_000), "42m");
  assert.equal(formatRuntime(100), "1m");
  assert.equal(formatRuntime(null), null);
  assert.equal(formatRuntime(0), null);
});

test("episode labels", (): void => {
  assert.equal(episodeCode(episode), "S1:E2");
  assert.equal(episodeCode(item({ kind: "Episode", indexNumber: 7 })), "E7");
  assert.equal(episodeCode(item({})), null);
  assert.equal(cardTitle(episode), "Lost");
  assert.equal(cardSubtitle(episode), "S1:E2 · Pilot");
  assert.equal(cardTitle(item({})), "Alien");
  assert.equal(cardSubtitle(item({})), "1979");
  assert.equal(cardSubtitle(item({ productionYear: null })), "");
});

test("cardLabel says the title, subtitle and watch state in words", (): void => {
  assert.equal(cardLabel(item({})), "Alien, 1979");
  assert.equal(cardLabel(episode), "Lost, S1:E2 · Pilot");
  assert.equal(
    cardLabel(item({ userData: { playbackPositionTicks: 0, played: true, isFavorite: false, playedPercentage: null } })),
    "Alien, 1979, watched",
  );
  assert.equal(
    cardLabel(item({ productionYear: null, userData: { playbackPositionTicks: 0, played: false, isFavorite: false, playedPercentage: 77.1046 } })),
    "Alien, 77% watched",
  );
});

test("a season card names its show above the season", (): void => {
  const season: MediaItem = item({ kind: "Season", name: "Season 17", seriesName: "South Park", seriesId: "s9" });
  assert.equal(cardTitle(season), "South Park");
  assert.equal(cardSubtitle(season), "Season 17");
  assert.equal(cardTitle(item({ kind: "Season", name: "Season 2" })), "Season 2");
});

test("imageUrl falls back to the show's poster, else to nothing", (): void => {
  const bare: Partial<MediaItem> = { kind: "Season", imageTags: {}, backdropImageTags: [] };
  assert.equal(
    imageUrl("http://host", item({ ...bare, seriesId: "s/9" }), "poster", 300),
    "http://host/Items/s%2F9/Images/Primary?fillWidth=300&quality=90",
  );
  assert.equal(imageUrl("http://host", item(bare), "poster", 300), null);
});

test("progressPercent prefers the server value and stays in range", (): void => {
  const half: MediaItem = item({
    userData: { playbackPositionTicks: 35_100_000_000, played: false, isFavorite: false, playedPercentage: null },
  });
  assert.equal(progressPercent(half), 50);
  assert.equal(canResume(half), true);
  assert.equal(canResume(item({})), false);
  const fromServer: MediaItem = item({
    userData: { playbackPositionTicks: 1, played: false, isFavorite: false, playedPercentage: 140 },
  });
  assert.equal(progressPercent(fromServer), 100);
  assert.equal(progressPercent(item({ runTimeTicks: null })), 0);
});

test("kinds", (): void => {
  assert.equal(isPlayable(item({})), true);
  assert.equal(isPlayable(episode), true);
  assert.equal(isPlayable(item({ kind: "Series" })), false);
  assert.equal(isShownLibrary(item({ collectionType: "movies" })), true);
  assert.equal(isShownLibrary(item({ collectionType: null })), true);
  assert.equal(isPlayable(item({ kind: "Audio" })), true);
  assert.equal(isShownLibrary(item({ collectionType: "music" })), true);
  assert.equal(isShownLibrary(item({ collectionType: "books" })), false);
});

test("imageUrl picks the right image and escapes its parts", (): void => {
  const server: string = "http://host:8096";
  assert.equal(
    imageUrl(server, item({}), "poster", 300),
    "http://host:8096/Items/i1/Images/Primary?fillWidth=300&quality=90&tag=p1",
  );
  assert.equal(
    imageUrl(server, item({}), "wide", 500),
    "http://host:8096/Items/i1/Images/Backdrop?fillWidth=500&quality=90&tag=b1",
  );
  assert.equal(
    imageUrl(server, item({ backdropImageTags: [] }), "wide", 500),
    "http://host:8096/Items/i1/Images/Primary?fillWidth=500&quality=90&tag=p1",
  );
  assert.equal(imageUrl(server, item({ imageTags: {}, backdropImageTags: [] }), "poster", 300), null);
  const hostile: string | null = imageUrl(server, item({ id: "a/b?c", imageTags: { Primary: "t&x=1" } }), "poster", 1);
  assert.equal(hostile, "http://host:8096/Items/a%2Fb%3Fc/Images/Primary?fillWidth=1&quality=90&tag=t%26x%3D1");
});

test("tracks", (): void => {
  const tracks: readonly Track[] = [
    { id: 1, kind: "audio", label: "eng", lang: "eng", selected: true },
    { id: 1, kind: "subtitle", label: "fre", lang: "fre", selected: false },
  ];
  assert.deepEqual(tracksOfKind(tracks, "subtitle"), [tracks[1]]);
  const changed: readonly Track[] = [tracks[0]!, { ...tracks[1]!, selected: true }];
  assert.notEqual(trackSignature(tracks), trackSignature(changed));
  assert.equal(trackSignature(tracks), trackSignature([...tracks]));
});

test("errorMessage", (): void => {
  assert.equal(errorMessage("Wrong user name or password."), "Wrong user name or password.");
  assert.equal(errorMessage(new Error("boom")), "boom");
  assert.equal(errorMessage({ odd: true }), "Something went wrong.");
});

test("imageWidth follows the screen density within bounds", (): void => {
  assert.equal(imageWidth(300, 1), 300);
  assert.equal(imageWidth(300, 1.5), 450);
  assert.equal(imageWidth(300, 4), 600);
  assert.equal(imageWidth(300, 0.5), 300);
  assert.equal(imageWidth(300, Number.NaN), 300);
});

test("routeKey separates the seasons a show page opens on", (): void => {
  assert.equal(routeKey({ name: "item", id: "s1", seasonId: "se2" }), "item:s1:se2");
});

test("routeKey separates pages", (): void => {
  assert.equal(routeKey({ name: "home" }), "home");
  assert.equal(routeKey({ name: "stats" }), "stats");
  assert.equal(routeKey({ name: "item", id: "a" }), "item:a");
  assert.equal(routeKey({ name: "library", id: "a", title: "Movies" }), "library:a");
  assert.notEqual(routeKey({ name: "search", term: "a" }), routeKey({ name: "search", term: "b" }));
});

test("seekTimeAt clamps to the media", (): void => {
  assert.equal(seekTimeAt(0.5, 100), 50);
  assert.equal(seekTimeAt(-1, 100), 0);
  assert.equal(seekTimeAt(3, 100), 100);
  assert.equal(seekTimeAt(0.5, 0), 0);
  assert.equal(seekTimeAt(Number.NaN, 100), 0);
});

test("pickSpotlight prefers something in progress that has a backdrop", (): void => {
  const plain: MediaItem = item({ id: "plain", backdropImageTags: [] });
  const pretty: MediaItem = item({ id: "pretty" });
  assert.deepEqual(pickSpotlight([plain, pretty], [item({ id: "new" })]), {
    item: pretty,
    label: "Continue watching",
  });
  assert.equal(pickSpotlight([plain], [pretty])?.label, "Recently added");
  assert.equal(pickSpotlight([plain], [plain]), null);
  assert.equal(pickSpotlight([], []), null);
});

test("watch time is shown in whole hours, grouped digits and days", (): void => {
  const hour: number = 36_000_000_000;
  assert.equal(ticksToHours(hour * 1234.9), 1234);
  assert.equal(ticksToHours(0), 0);
  assert.equal(ticksToHours(-hour), 0);
  assert.equal(ticksToHours(Number.NaN), 0);
  assert.equal(formatCount(1234), "1,234");
  assert.equal(formatCount(7), "7");
  assert.equal(formatDays(hour * 36), "1.5 days");
  assert.equal(formatDays(hour * 24 * 1234), "1,234.0 days");
  assert.equal(formatDays(0), "0.0 days");
});

test("sharePercent scales bars against the largest one", (): void => {
  assert.equal(sharePercent(50, 200), 25);
  assert.equal(sharePercent(200, 200), 100);
  assert.equal(sharePercent(300, 200), 100);
  assert.equal(sharePercent(5, 0), 0);
  assert.equal(sharePercent(Number.NaN, 10), 0);
});

test("preferred language picks a track only when a switch is needed", (): void => {
  const tracks: readonly Track[] = [
    { id: 1, kind: "audio", label: "English", lang: "eng", selected: true },
    { id: 2, kind: "audio", label: "Français", lang: "fra", selected: false },
    { id: 1, kind: "subtitle", label: "Français", lang: "fr", selected: false },
  ];
  assert.equal(sameLanguage("FRE", "fr"), true);
  assert.equal(sameLanguage("eng", "fre"), false);
  assert.equal(sameLanguage(null, "eng"), false);
  assert.equal(trackToSelect(tracks, "audio", "fre")?.id, 2);
  assert.equal(trackToSelect(tracks, "audio", "en"), null);
  assert.equal(trackToSelect(tracks, "audio", ""), null);
  assert.equal(trackToSelect(tracks, "audio", "jpn"), null);
  assert.equal(trackToSelect(tracks, "subtitle", "fre")?.id, 1);
});

test("segments, queues and chapters are located by position", (): void => {
  const intro = { kind: "intro", start: 10, end: 70 } as const;
  assert.equal(activeSegment([intro], 9), null);
  assert.equal(activeSegment([intro], 30), intro);
  assert.equal(activeSegment([intro], 69.5), null);
  assert.equal(nextInQueue(["a", "b", "c"], "b", 1), "c");
  assert.equal(nextInQueue(["a", "b", "c"], "a", -1), null);
  assert.equal(nextInQueue(["a", "b", "c"], "c", 1), null);
  assert.equal(nextInQueue(["a"], "z", 1), null);
  const chapters = [
    { title: "One", time: 0 },
    { title: "Two", time: 60 },
  ];
  assert.equal(chapterAt(chapters, 59), 0);
  assert.equal(chapterAt(chapters, 60), 1);
  assert.equal(chapterAt([], 5), -1);
});

test("an http address is unencrypted", (): void => {
  assert.equal(isUnencrypted("http://192.168.1.10:8096"), true);
});

test("an address without a scheme is unencrypted", (): void => {
  assert.equal(isUnencrypted("media.local:8096"), true);
});

test("an https address is encrypted, whatever its case and spaces", (): void => {
  assert.equal(isUnencrypted("  HTTPS://media.example "), false);
});

test("an empty address shows no warning", (): void => {
  assert.equal(isUnencrypted("   "), false);
});

test("firstRegularSeason skips Specials", (): void => {
  const specials: MediaItem = item({ id: "s0", kind: "Season", indexNumber: 0 });
  const one: MediaItem = item({ id: "s1", kind: "Season", indexNumber: 1 });
  assert.equal(firstRegularSeason([specials, one]), one);
});

test("firstRegularSeason falls back to Specials when they are all there is", (): void => {
  const specials: MediaItem = item({ id: "s0", kind: "Season", indexNumber: 0 });
  assert.equal(firstRegularSeason([specials]), specials);
});

test("firstRegularSeason of a show without seasons is undefined", (): void => {
  assert.equal(firstRegularSeason([]), undefined);
});

const ARROW_CASES: readonly (readonly [string, number, number, number | null])[] = [
  ["ArrowDown", 0, 3, 1],
  ["ArrowRight", 2, 3, 0],
  ["ArrowUp", 0, 3, 2],
  ["ArrowLeft", 2, 3, 1],
  ["Home", 2, 3, 0],
  ["End", 0, 3, 2],
  ["ArrowDown", -1, 3, 0],
  ["ArrowUp", -1, 3, 2],
  ["Enter", 1, 3, null],
  ["ArrowDown", 0, 0, null],
];

for (const [key, index, count, expected] of ARROW_CASES) {
  test(`arrowTarget moves ${key} from ${index} of ${count} to ${String(expected)}`, (): void => {
    assert.equal(arrowTarget(key, index, count), expected);
  });
}
