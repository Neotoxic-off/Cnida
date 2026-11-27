import assert from "node:assert/strict";
import { test } from "node:test";

import type { Track } from "./types.ts";
import { needsHlsJs, toPlayerState, videoTracks, type MediaSnapshot } from "./video.ts";

const PLAYING: MediaSnapshot = {
  currentTime: 12.5,
  duration: 600,
  paused: false,
  volume: 0.8,
  muted: false,
  playbackRate: 1.5,
  ended: false,
  readyState: 4,
  seeking: false,
};

test("needsHlsJs uses hls.js for HLS the web view cannot play", (): void => {
  assert.equal(needsHlsJs(true, ""), true);
});

test("needsHlsJs leaves HLS to a web view that plays it (iOS)", (): void => {
  assert.equal(needsHlsJs(true, "maybe"), false);
});

test("needsHlsJs leaves a plain file to the element", (): void => {
  assert.equal(needsHlsJs(false, ""), false);
});

test("toPlayerState reads the element in the player's units", (): void => {
  const state = toPlayerState(PLAYING, [], false);
  assert.equal(state.position, 12.5);
  assert.equal(state.duration, 600);
  assert.equal(state.volume, 80);
  assert.equal(state.speed, 1.5);
  assert.equal(state.buffering, false);
  assert.equal(state.idle, false);
});

test("toPlayerState shows no length before the metadata or for a live stream", (): void => {
  assert.equal(toPlayerState({ ...PLAYING, duration: Number.NaN }, [], false).duration, 0);
  assert.equal(toPlayerState({ ...PLAYING, duration: Number.POSITIVE_INFINITY }, [], false).duration, 0);
});

test("toPlayerState is buffering while seeking or short of data", (): void => {
  assert.equal(toPlayerState({ ...PLAYING, seeking: true }, [], false).buffering, true);
  assert.equal(toPlayerState({ ...PLAYING, readyState: 2 }, [], false).buffering, true);
});

test("toPlayerState is idle once the stream failed", (): void => {
  assert.equal(toPlayerState(PLAYING, [], true).idle, true);
});

test("videoTracks lists audio and subtitles, numbered in their own lists", (): void => {
  const tracks: Track[] = videoTracks(
    [
      { label: "", language: "eng", enabled: true },
      { label: "Commentary", language: "", enabled: false },
    ],
    [
      { kind: "metadata", label: "chapters", language: "", mode: "hidden" },
      { kind: "subtitles", label: "French", language: "fre", mode: "showing" },
      { kind: "captions", label: "", language: "", mode: "disabled" },
    ],
  );
  assert.deepEqual(tracks, [
    { id: 0, kind: "audio", label: "eng", lang: "eng", selected: true },
    { id: 1, kind: "audio", label: "Commentary", lang: null, selected: false },
    { id: 1, kind: "subtitle", label: "French", lang: "fre", selected: true },
    { id: 2, kind: "subtitle", label: "Track 3", lang: null, selected: false },
  ]);
});
