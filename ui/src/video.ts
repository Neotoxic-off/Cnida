// Mobile playback: an HTML5 <video> stands in for libmpv. The backend relays the player
// commands as `video-action` events and turns the state pushed here into `player-state`.

import * as api from "./api.ts";
import { h } from "./dom.ts";
import { errorMessage } from "./format.ts";
import type { PlayerState, Track, VideoAction, VideoLoad, VideoSubtitle } from "./types.ts";

const STATE_INTERVAL_MS: number = 250;
const HLS_SCRIPT: string = "vendor/hls.light.min.js";
const HLS_MIME: string = "application/vnd.apple.mpegurl";
/** `Hls.Events.ERROR` in hls.js. */
const HLS_ERROR_EVENT: string = "hlsError";
/** `HTMLMediaElement.HAVE_FUTURE_DATA`: enough data to play on. */
const HAVE_FUTURE_DATA: number = 3;

/** The part of hls.js (ui/static/vendor) used here. */
interface Hls {
  loadSource(url: string): void;
  attachMedia(media: HTMLMediaElement): void;
  on(event: string, handler: (event: string, data: HlsErrorData) => void): void;
  destroy(): void;
}

interface HlsErrorData {
  readonly fatal: boolean;
  readonly details: string;
}

type HlsConstructor = new () => Hls;

/** An entry of `HTMLMediaElement.audioTracks`, which only Safari ships. */
export interface AudioTrackLike {
  readonly label: string;
  readonly language: string;
  enabled: boolean;
}

export type TextTrackLike = Pick<TextTrack, "kind" | "label" | "language" | "mode">;

declare global {
  interface Window {
    readonly Hls?: HlsConstructor;
  }
  interface HTMLMediaElement {
    readonly audioTracks?: ArrayLike<AudioTrackLike>;
  }
  interface HTMLVideoElement {
    /** iPhone: the only way to fullscreen, with the system's own controls. */
    readonly webkitEnterFullscreen?: () => void;
    readonly webkitExitFullscreen?: () => void;
    readonly webkitDisplayingFullscreen?: boolean;
  }
}

export type MediaSnapshot = Pick<
  HTMLMediaElement,
  "currentTime" | "duration" | "paused" | "volume" | "muted" | "playbackRate" | "ended" | "readyState" | "seeking"
>;

/** Whether an HLS stream needs hls.js: only when the web view cannot play HLS itself (iOS can). */
export function needsHlsJs(hls: boolean, canPlayHls: string): boolean {
  return hls && canPlayHls === "";
}

function trackLabel(label: string, language: string, index: number): string {
  if (label !== "") {
    return label;
  }
  return language !== "" ? language : `Track ${index + 1}`;
}

/** The tracks of the element, numbered by their index in their own list. */
export function videoTracks(audio: ArrayLike<AudioTrackLike>, text: ArrayLike<TextTrackLike>): Track[] {
  const audioTracks: Track[] = Array.from(audio, (track: AudioTrackLike, index: number): Track => ({
    id: index,
    kind: "audio",
    label: trackLabel(track.label, track.language, index),
    lang: track.language === "" ? null : track.language,
    selected: track.enabled,
  }));
  const subtitleTracks: Track[] = Array.from(text, (track: TextTrackLike, index: number): Track | null =>
    track.kind === "subtitles" || track.kind === "captions"
      ? {
          id: index,
          kind: "subtitle",
          label: trackLabel(track.label, track.language, index),
          lang: track.language === "" ? null : track.language,
          selected: track.mode === "showing",
        }
      : null,
  ).filter((track: Track | null): track is Track => track !== null);
  return [...audioTracks, ...subtitleTracks];
}

/** What the player shows, read from the element; `failed` once it gave up on the stream. */
export function toPlayerState(media: MediaSnapshot, tracks: readonly Track[], failed: boolean): PlayerState {
  return {
    // shortcut: the backend knows the title, the element does not; it fills it in if it wants one.
    title: "",
    position: media.currentTime,
    // NaN before the metadata, Infinity for a live stream: no length to show either way.
    duration: Number.isFinite(media.duration) ? media.duration : 0,
    paused: media.paused,
    buffering: media.seeking || media.readyState < HAVE_FUTURE_DATA,
    volume: Math.round(media.volume * 100),
    muted: media.muted,
    speed: media.playbackRate,
    // The element has no subtitle size, delay or height: these controls are hidden on mobile.
    subScale: 1,
    subDelay: 0,
    subPos: 100,
    chapters: [],
    ended: media.ended,
    idle: failed,
    tracks,
  };
}

let hlsScript: Promise<HlsConstructor> | null = null;

/** Loads the vendored hls.js once, on the devices that need it. */
function loadHls(): Promise<HlsConstructor> {
  hlsScript ??= new Promise((resolve: (value: HlsConstructor) => void, reject: (error: Error) => void): void => {
    const script: HTMLScriptElement = document.createElement("script");
    script.src = HLS_SCRIPT;
    script.addEventListener("load", (): void => {
      if (window.Hls === undefined) {
        reject(new Error(`${HLS_SCRIPT} loaded but did not define Hls`));
      } else {
        resolve(window.Hls);
      }
    });
    script.addEventListener("error", (): void => reject(new Error(`Could not load ${HLS_SCRIPT}`)));
    document.head.append(script);
  });
  return hlsScript;
}

function subtitleTrack(subtitle: VideoSubtitle): HTMLTrackElement {
  const track: HTMLTrackElement = document.createElement("track");
  track.kind = "subtitles";
  track.label = subtitle.title;
  track.src = subtitle.url;
  if (subtitle.language !== null) {
    track.srclang = subtitle.language;
  }
  return track;
}

/** Enters or leaves fullscreen with the player root, or with the video alone on an iPhone. */
export function setVideoFullscreen(root: HTMLElement, video: HTMLVideoElement, next: boolean): Promise<void> {
  if (next) {
    if (!document.fullscreenEnabled && video.webkitEnterFullscreen !== undefined) {
      video.webkitEnterFullscreen();
      return Promise.resolve();
    }
    return root.requestFullscreen();
  }
  if (document.fullscreenElement) {
    return document.exitFullscreen();
  }
  if (video.webkitDisplayingFullscreen === true && video.webkitExitFullscreen !== undefined) {
    video.webkitExitFullscreen();
  }
  return Promise.resolve();
}

/** The `<video>` element that plays on mobile, driven by the backend's events. */
export function createVideo(notify: (message: string) => void): HTMLVideoElement {
  const video: HTMLVideoElement = h("video", "player-video");
  video.playsInline = true;
  // Subtitle files come from the server, another origin: without CORS mode the tracks stay empty.
  video.crossOrigin = "anonymous";
  let hls: Hls | null = null;
  let timer: number = 0;
  let loadId: number = 0;
  let startAt: number = 0;
  let failed: boolean = false;

  function push(): void {
    const tracks: Track[] = videoTracks(video.audioTracks ?? [], video.textTracks);
    api.videoState(toPlayerState(video, tracks, failed)).catch((error: unknown): void => notify(errorMessage(error)));
  }

  function unload(): void {
    loadId += 1;
    window.clearInterval(timer);
    timer = 0;
    failed = false;
    hls?.destroy();
    hls = null;
    video.removeAttribute("src");
    video.querySelectorAll("track").forEach((track: HTMLTrackElement): void => track.remove());
    video.load();
  }

  /** Tells the backend the stream is over, then lets it go. */
  function finish(): void {
    push();
    unload();
  }

  function fail(message: string): void {
    notify(message);
    failed = true;
    finish();
  }

  function play(id: number): void {
    video.play().catch((error: unknown): void => {
      // A newer load or a stop interrupts the previous play: that is not a failure.
      if (id === loadId) {
        notify(errorMessage(error));
      }
    });
  }

  async function load(request: VideoLoad): Promise<void> {
    unload();
    const id: number = loadId;
    startAt = request.startSeconds;
    video.append(...request.subtitles.map(subtitleTrack));
    timer = window.setInterval(push, STATE_INTERVAL_MS);
    if (needsHlsJs(request.hls, video.canPlayType(HLS_MIME))) {
      const Hls: HlsConstructor = await loadHls();
      if (id !== loadId) {
        return;
      }
      const instance: Hls = new Hls();
      instance.on(HLS_ERROR_EVENT, (_event: string, data: HlsErrorData): void => {
        if (data.fatal) {
          fail(`The video could not be played (${data.details})`);
        }
      });
      instance.loadSource(request.url);
      instance.attachMedia(video);
      hls = instance;
    } else {
      video.src = request.url;
    }
    play(id);
  }

  function apply(action: VideoAction): void {
    switch (action.type) {
      case "togglePause":
        if (video.paused) {
          play(loadId);
        } else {
          video.pause();
        }
        break;
      case "pause":
        video.pause();
        break;
      case "stop":
        unload();
        break;
      case "seek":
        video.currentTime = action.seconds;
        break;
      case "setVolume":
        video.volume = action.volume / 100;
        break;
      case "toggleMute":
        video.muted = !video.muted;
        break;
      case "setSpeed":
        video.playbackRate = action.speed;
        break;
      case "selectAudio":
        Array.from(video.audioTracks ?? []).forEach((track: AudioTrackLike, index: number): void => {
          track.enabled = index === action.id;
        });
        break;
      case "selectSubtitle":
        Array.from(video.textTracks).forEach((track: TextTrack, index: number): void => {
          track.mode = index === action.id ? "showing" : "disabled";
        });
        break;
      case "setSubScale":
      case "setSubDelay":
      case "setSubPos":
        // The element has none of these; their controls are hidden on mobile.
        break;
    }
  }

  video.addEventListener("loadedmetadata", (): void => {
    if (startAt > 0) {
      video.currentTime = startAt;
      startAt = 0;
    }
  });
  video.addEventListener("ended", (): void => {
    if (timer !== 0) {
      finish();
    }
  });
  video.addEventListener("error", (): void => {
    // Unloading empties the element, which may report it: only a loaded stream can fail.
    if (timer !== 0) {
      fail(video.error?.message || "The video could not be played");
    }
  });
  void api.onVideoLoad((request: VideoLoad): void => {
    load(request).catch((error: unknown): void => fail(errorMessage(error)));
  });
  void api.onVideoAction(apply);
  return video;
}
