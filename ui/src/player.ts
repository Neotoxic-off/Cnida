// The player overlay: controls drawn over the video that libmpv renders under the page.

import * as api from "./api.ts";
import { draggable, isMobile, windowControls } from "./chrome.ts";
import { arrowNavigation, button, h, icon, iconButton, setIcon, type IconName } from "./dom.ts";
import {
  activeSegment,
  chapterAt,
  errorMessage,
  formatClock,
  nextInQueue,
  seekTimeAt,
  trackSignature,
  tracksOfKind,
  trackToSelect,
} from "./format.ts";
import { languagesFor, loadPrefs, savePrefs, withShowLanguage, type Languages } from "./prefs.ts";
import type {
  Chapter,
  NowPlaying,
  PlaybackClosed,
  PlayerAction,
  PlayerState,
  Segment,
  Track,
  TrackKind,
} from "./types.ts";
import { createVideo, setVideoFullscreen } from "./video.ts";

const HIDE_CONTROLS_AFTER_MS: number = 3000;
const SEEK_STEP_SECONDS: number = 10;
const VOLUME_STEP: number = 5;
const SPEEDS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2];
const UP_NEXT_SECONDS: number = 10;
const SUBTITLE_SIZE_STEP: number = 0.1;
const SUBTITLE_DELAY_STEP: number = 0.1;
const SUBTITLE_POSITION_STEP: number = 5;

export interface PlayerView {
  /** Shows the overlay while the player loads. */
  open(): void;
  /** Hides the overlay; used when playback could not even start. */
  close(): void;
  /** Playback began: what is playing, and the list it is part of (empty when on its own). */
  started(info: NowPlaying, queue: readonly string[]): void;
}

interface MenuItem {
  readonly label: string;
  readonly selected: boolean;
  readonly choose: () => void;
}

/** A button that opens a list of choices above itself. */
interface Menu {
  readonly element: HTMLElement;
  /** The opened panel, for controls that are not choices. */
  readonly panel: HTMLElement;
  isOpen(): boolean;
  close(): void;
  /** Replaces the choices; the menu disappears when there are fewer than `minimum`. */
  setItems(items: readonly MenuItem[], minimum: number): void;
}

function createMenu(iconName: IconName, label: string): Menu {
  const panel: HTMLElement = h("div", "menu-panel", h("span", "menu-title", label));
  panel.setAttribute("role", "menu");
  panel.hidden = true;
  const list: HTMLElement = h("div", "menu-list");
  panel.append(list);
  arrowNavigation(list);

  function setOpen(open: boolean): void {
    panel.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
    if (open) {
      // The keyboard starts on the current choice.
      (list.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? list.querySelector("button"))?.focus();
    }
  }

  const trigger: HTMLButtonElement = iconButton(iconName, label, (): void => setOpen(panel.hidden));
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  const element: HTMLElement = h("div", "menu", trigger, panel);
  document.addEventListener("pointerdown", (event: PointerEvent): void => {
    if (!panel.hidden && event.target instanceof Node && !element.contains(event.target)) {
      setOpen(false);
    }
  });

  return {
    element,
    panel,
    isOpen: (): boolean => !panel.hidden,
    close: (): void => setOpen(false),
    setItems(items: readonly MenuItem[], minimum: number): void {
      element.hidden = items.length < minimum;
      list.replaceChildren(
        ...items.map((item: MenuItem): HTMLButtonElement => {
          const entry: HTMLButtonElement = button(
            "menu-item",
            (): void => {
              item.choose();
              setOpen(false);
            },
            h("span", "menu-check", item.selected ? icon("check") : null),
            item.label,
          );
          entry.setAttribute("role", "menuitemradio");
          entry.setAttribute("aria-checked", String(item.selected));
          return entry;
        }),
      );
    },
  };
}

/** A value with a button on each side to lower and raise it. */
interface Stepper {
  readonly row: HTMLElement;
  readonly value: HTMLElement;
}

function stepper(label: string, onStep: (direction: -1 | 1) => void): Stepper {
  const value: HTMLElement = h("span", "menu-step-value");
  const less: HTMLButtonElement = button("menu-step-button", (): void => onStep(-1), "−");
  const more: HTMLButtonElement = button("menu-step-button", (): void => onStep(1), "+");
  less.setAttribute("aria-label", `${label}: less`);
  more.setAttribute("aria-label", `${label}: more`);
  return { row: h("div", "menu-step", h("span", "menu-step-label", label), less, value, more), value };
}

function range(className: string, label: string): HTMLInputElement {
  const input: HTMLInputElement = h("input", `range ${className}`);
  input.type = "range";
  input.min = "0";
  input.step = "any";
  input.setAttribute("aria-label", label);
  return input;
}

function paint(input: HTMLInputElement): void {
  const max: number = Number(input.max);
  const percent: number = max > 0 ? (Number(input.value) / max) * 100 : 0;
  input.style.setProperty("--fill", `${percent}%`);
}

export function createPlayer(
  root: HTMLElement,
  onClosed: (closed: PlaybackClosed) => void,
  notify: (message: string) => void,
  playItem: (itemId: string, queue: readonly string[]) => void,
): PlayerView {
  let state: PlayerState | null = null;
  let now: NowPlaying | null = null;
  let queue: readonly string[] = [];
  let seeking: boolean = false;
  let fullscreen: boolean = false;
  let signature: string = "";
  let trackSet: string = "";
  let chapterKey: string = "";
  let markKey: string = "";
  let hideTimer: number = 0;
  let countdownTimer: number = 0;
  // Mobile has no libmpv: the page plays the video itself.
  const video: HTMLVideoElement | null = isMobile() ? createVideo(notify) : null;

  function send(action: PlayerAction): void {
    api.playerCommand(action).catch((error: unknown): void => notify(errorMessage(error)));
  }

  function stop(): void {
    // Still loading: nothing to wait for, the backend drops the play when its answer comes.
    if (now === null) {
      hide();
    } else {
      root.classList.add("loading");
    }
    api.stopPlayback().catch((error: unknown): void => notify(errorMessage(error)));
  }

  function showFullscreen(next: boolean): void {
    fullscreen = next;
    setIcon(fullscreenButton, next ? "exitFullscreen" : "fullscreen", next ? "Exit fullscreen (F)" : "Fullscreen (F)");
  }

  function setFullscreen(next: boolean): void {
    showFullscreen(next);
    const request: Promise<void> = video === null ? api.setFullscreen(next) : setVideoFullscreen(root, video, next);
    request.catch((error: unknown): void => notify(errorMessage(error)));
  }

  /** The system can leave fullscreen on its own (back gesture, the iPhone's video controls). */
  function syncFullscreen(): void {
    if (fullscreen && !document.fullscreenElement) {
      showFullscreen(false);
    }
  }

  function toggleControls(): void {
    if (root.classList.contains("idle")) {
      wake();
    } else {
      window.clearTimeout(hideTimer);
      root.classList.add("idle");
    }
  }

  /** Briefly shows what a shortcut or a click on the video just did. */
  function flashIcon(name: IconName): void {
    flash.replaceChildren(icon(name));
    flash.classList.remove("show");
    // Reading a layout property restarts the animation for back-to-back actions.
    void flash.offsetWidth;
    flash.classList.add("show");
  }

  function togglePause(): void {
    if (state !== null) {
      flashIcon(state.paused ? "play" : "pause");
    }
    send({ type: "togglePause" });
  }

  function seekBy(delta: number): void {
    if (state !== null) {
      flashIcon(delta < 0 ? "rewind" : "forward");
      send({ type: "seek", seconds: Math.min(state.duration, Math.max(0, state.position + delta)) });
    }
  }

  function volumeBy(delta: number): void {
    if (state !== null) {
      send({ type: "setVolume", volume: Math.min(100, Math.max(0, state.volume + delta)) });
    }
  }

  /** What plays before (`-1`) or after (`1`) the current item: its list first, else its show. */
  function neighbour(step: -1 | 1): string | null {
    if (now === null) {
      return null;
    }
    if (queue.length > 0) {
      return nextInQueue(queue, now.itemId, step);
    }
    return step === 1 ? now.nextId : now.previousId;
  }

  function playNeighbour(step: -1 | 1): void {
    const target: string | null = neighbour(step);
    if (target !== null) {
      playItem(target, queue);
    }
  }

  function skipSegment(): void {
    const segment: Segment | null = state === null || now === null ? null : activeSegment(now.segments, state.position);
    if (segment === null) {
      return;
    }
    // Skipping the credits of an episode means wanting the next one.
    if (segment.kind === "outro" && neighbour(1) !== null) {
      playNeighbour(1);
    } else {
      send({ type: "seek", seconds: segment.end });
    }
  }

  const title: HTMLElement = h("span", "player-title");
  const status: HTMLElement = h("div", "player-status", h("span", "spinner"));
  status.setAttribute("role", "status");
  status.setAttribute("aria-label", "Loading");
  const flash: HTMLElement = h("div", "player-flash");
  const surface: HTMLElement = h("div", "player-surface");
  const cover: HTMLImageElement = h("img", "player-cover");
  cover.alt = "";
  cover.hidden = true;
  const playButton: HTMLButtonElement = iconButton("pause", "Pause (Space)", togglePause);
  playButton.classList.add("large");
  const previousButton: HTMLButtonElement = iconButton("skipBack", "Previous", (): void => playNeighbour(-1));
  const nextButton: HTMLButtonElement = iconButton("skipForward", "Next (N)", (): void => playNeighbour(1));
  const skipButton: HTMLButtonElement = button("button skip-button", skipSegment, "");
  skipButton.hidden = true;
  const muteButton: HTMLButtonElement = iconButton("volume", "Mute (M)", (): void => send({ type: "toggleMute" }));
  const fullscreenButton: HTMLButtonElement = iconButton("fullscreen", "Fullscreen (F)", (): void =>
    setFullscreen(!fullscreen),
  );
  const time: HTMLElement = h("span", "player-time", "0:00");
  const total: HTMLElement = h("span", "player-time muted", "0:00");
  const seek: HTMLInputElement = range("seek", "Seek");
  const seekTip: HTMLElement = h("span", "seek-tip");
  const seekMarks: HTMLElement = h("div", "seek-marks");
  const seekWrap: HTMLElement = h("div", "seek-wrap", seek, seekMarks, seekTip);
  const volume: HTMLInputElement = range("volume", "Volume");
  volume.max = "100";
  const audio: Menu = createMenu("audio", "Audio");
  const subtitles: Menu = createMenu("captions", "Subtitles");
  const speed: Menu = createMenu("speed", "Speed");
  const chapters: Menu = createMenu("list", "Chapters");
  const menus: readonly Menu[] = [audio, subtitles, speed, chapters];
  const anyMenuOpen = (): boolean => menus.some((menu: Menu): boolean => menu.isOpen());
  const closeMenus = (): void => menus.forEach((menu: Menu): void => menu.close());

  // Subtitle look and timing live under the subtitle choices.
  const subtitleSize: Stepper = stepper("Size", (direction: -1 | 1): void => {
    if (state !== null) {
      send({ type: "setSubScale", scale: state.subScale + direction * SUBTITLE_SIZE_STEP });
    }
  });
  const subtitleDelay: Stepper = stepper("Delay", (direction: -1 | 1): void => {
    if (state !== null) {
      send({ type: "setSubDelay", seconds: state.subDelay + direction * SUBTITLE_DELAY_STEP });
    }
  });
  const subtitleHeight: Stepper = stepper("Height", (direction: -1 | 1): void => {
    if (state !== null) {
      // The player counts from the top: raising the subtitles lowers the number.
      send({ type: "setSubPos", position: state.subPos - direction * SUBTITLE_POSITION_STEP });
    }
  });
  subtitles.panel.append(h("div", "menu-extra", subtitleSize.row, subtitleDelay.row, subtitleHeight.row));

  // Shown between two episodes: the next one starts by itself unless the user says no.
  const upNextText: HTMLElement = h("p", "upnext-text");
  const upNext: HTMLElement = h(
    "div",
    "player-upnext",
    upNextText,
    h(
      "div",
      "actions",
      button("button primary large", (): void => finishCountdown(true), icon("play"), "Play now"),
      button("button large", (): void => finishCountdown(false), "Cancel"),
    ),
  );
  upNext.hidden = true;
  let upNextId: string | null = null;

  function startCountdown(itemId: string): void {
    let left: number = UP_NEXT_SECONDS;
    upNextId = itemId;
    upNext.hidden = false;
    status.hidden = true;
    root.classList.remove("idle");
    const tick = (): void => {
      upNextText.textContent = `Next episode in ${left} s`;
      if (left <= 0) {
        finishCountdown(true);
      } else {
        left -= 1;
        countdownTimer = window.setTimeout(tick, 1000);
      }
    };
    tick();
  }

  function finishCountdown(play: boolean): void {
    const target: string | null = upNextId;
    window.clearTimeout(countdownTimer);
    countdownTimer = 0;
    upNextId = null;
    upNext.hidden = true;
    if (play && target !== null) {
      playItem(target, queue);
    } else {
      hide();
    }
  }

  function showTime(position: number, duration: number): void {
    time.textContent = formatClock(position);
    total.textContent = formatClock(duration);
  }

  function wake(): void {
    root.classList.remove("idle");
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout((): void => {
      // Controls stay while paused, while dragging, while a menu is open, between episodes.
      const busy: boolean = state === null || state.paused || seeking || anyMenuOpen() || upNextId !== null;
      root.classList.toggle("idle", !busy);
    }, HIDE_CONTROLS_AFTER_MS);
  }

  function trackItems(tracks: readonly Track[], kind: TrackKind): MenuItem[] {
    return tracksOfKind(tracks, kind).map(
      (track: Track): MenuItem => ({
        label: track.label,
        selected: track.selected,
        choose: (): void => {
          if (track.lang !== null) {
            rememberForShow(kind === "audio" ? { audioLang: track.lang } : { subtitleLang: track.lang });
          }
          send(kind === "audio" ? { type: "selectAudio", id: track.id } : { type: "selectSubtitle", id: track.id });
        },
      }),
    );
  }

  /** A choice made in an episode is made again for the rest of its show; a movie's stays with it. */
  function rememberForShow(choice: Partial<Languages>): void {
    const seriesId: string | null = now?.seriesId ?? null;
    if (seriesId !== null) {
      savePrefs(withShowLanguage(loadPrefs(), seriesId, choice));
    }
  }

  /** Picks the audio and subtitles the user prefers, once per set of tracks. */
  function applyPreferences(tracks: readonly Track[]): void {
    const prefs: Languages = languagesFor(loadPrefs(), now?.seriesId ?? null);
    const wantedAudio: Track | null = trackToSelect(tracks, "audio", prefs.audioLang);
    if (wantedAudio !== null) {
      send({ type: "selectAudio", id: wantedAudio.id });
    }
    if (prefs.subtitleLang === "off") {
      if (tracksOfKind(tracks, "subtitle").some((track: Track): boolean => track.selected)) {
        send({ type: "selectSubtitle", id: null });
      }
    } else {
      const wantedSubtitle: Track | null = trackToSelect(tracks, "subtitle", prefs.subtitleLang);
      if (wantedSubtitle !== null) {
        send({ type: "selectSubtitle", id: wantedSubtitle.id });
      }
    }
  }

  function drawChapters(list: readonly Chapter[], position: number, duration: number): void {
    const current: number = chapterAt(list, position);
    const nextKey: string = `${list.length}:${current}`;
    if (nextKey !== chapterKey) {
      chapterKey = nextKey;
      chapters.setItems(
        list.map(
          (chapter: Chapter, index: number): MenuItem => ({
            label: `${formatClock(chapter.time)}  ${chapter.title === "" ? `Chapter ${index + 1}` : chapter.title}`,
            selected: index === current,
            choose: (): void => send({ type: "seek", seconds: chapter.time }),
          }),
        ),
        2,
      );
    }
    const nextMarks: string = `${list.length}:${duration}`;
    if (nextMarks !== markKey) {
      markKey = nextMarks;
      seekMarks.replaceChildren(
        ...list
          .filter((chapter: Chapter): boolean => duration > 0 && chapter.time > 0 && chapter.time < duration)
          .map((chapter: Chapter): HTMLElement => {
            const mark: HTMLElement = h("span", "");
            mark.style.left = `${(chapter.time / duration) * 100}%`;
            return mark;
          }),
      );
    }
  }

  function draw(next: PlayerState): void {
    const previous: PlayerState | null = state;
    state = next;
    title.textContent = next.title;
    const ready: boolean = next.duration > 0 && !next.buffering;
    status.hidden = ready;
    // The window is see-through: stay opaque until there is a picture, and once it is gone.
    if (next.ended) {
      root.classList.add("loading");
    } else if (ready) {
      root.classList.remove("loading");
    }
    if (!seeking) {
      seek.max = String(next.duration);
      seek.value = String(next.position);
      paint(seek);
      showTime(next.position, next.duration);
    }
    if (document.activeElement !== volume) {
      volume.value = String(next.muted ? 0 : next.volume);
      paint(volume);
    }
    if (previous === null || previous.paused !== next.paused) {
      setIcon(playButton, next.paused ? "play" : "pause", next.paused ? "Play (Space)" : "Pause (Space)");
      root.classList.toggle("paused", next.paused);
      wake();
    }
    if (previous === null || previous.muted !== next.muted) {
      setIcon(muteButton, next.muted ? "mute" : "volume", next.muted ? "Unmute (M)" : "Mute (M)");
    }
    if (previous === null || previous.speed !== next.speed) {
      speed.setItems(
        SPEEDS.map(
          (value: number): MenuItem => ({
            label: value === 1 ? "Normal" : `${value}×`,
            selected: value === next.speed,
            choose: (): void => send({ type: "setSpeed", speed: value }),
          }),
        ),
        1,
      );
    }
    subtitleSize.value.textContent = `${Math.round(next.subScale * 100)}%`;
    subtitleDelay.value.textContent = `${next.subDelay.toFixed(1)} s`;
    subtitleHeight.value.textContent = `${Math.round(100 - next.subPos)}%`;
    drawChapters(next.chapters, next.position, next.duration);

    const segment: Segment | null = now === null ? null : activeSegment(now.segments, next.position);
    skipButton.hidden = segment === null;
    if (segment !== null) {
      skipButton.textContent = segment.kind === "intro" ? "Skip intro" : "Skip credits";
    }

    const nextSignature: string = trackSignature(next.tracks);
    // Rebuilding on every tick would reset a menu the user is reading.
    if (nextSignature !== signature) {
      signature = nextSignature;
      const subtitleItems: MenuItem[] = trackItems(next.tracks, "subtitle");
      const off: MenuItem = {
        label: "Off",
        selected: !subtitleItems.some((item: MenuItem): boolean => item.selected),
        choose: (): void => {
          rememberForShow({ subtitleLang: "off" });
          send({ type: "selectSubtitle", id: null });
        },
      };
      // One audio track is no choice; "Off" alone means there is nothing to turn on.
      audio.setItems(trackItems(next.tracks, "audio"), 2);
      subtitles.setItems([off, ...subtitleItems], 2);
    }
    // Subtitle files arrive after the stream: preferences apply again when tracks appear,
    // never when only the selection changed.
    const nextTrackSet: string = next.tracks.map((track: Track): string => `${track.kind}:${track.id}`).join("|");
    if (nextTrackSet !== trackSet) {
      trackSet = nextTrackSet;
      applyPreferences(next.tracks);
    }
  }

  /** Forgets everything about the file that was playing. */
  function reset(): void {
    window.clearTimeout(countdownTimer);
    countdownTimer = 0;
    upNextId = null;
    upNext.hidden = true;
    skipButton.hidden = true;
    closeMenus();
    state = null;
    signature = "";
    trackSet = "";
    chapterKey = "";
    markKey = "";
    seekMarks.replaceChildren();
  }

  function hide(): void {
    root.hidden = true;
    root.classList.remove("idle", "paused", "loading", "audio");
    document.documentElement.classList.remove("playing");
    window.clearTimeout(hideTimer);
    reset();
    now = null;
    queue = [];
    cover.hidden = true;
    if (fullscreen) {
      setFullscreen(false);
    }
  }

  function escape(): void {
    if (anyMenuOpen()) {
      closeMenus();
    } else if (upNextId !== null) {
      finishCountdown(false);
    } else if (fullscreen) {
      setFullscreen(false);
    } else {
      stop();
    }
  }

  function onKey(event: KeyboardEvent): void {
    if (root.hidden) {
      return;
    }
    const actions: Readonly<Record<string, () => void>> = {
      " ": togglePause,
      k: togglePause,
      m: (): void => send({ type: "toggleMute" }),
      f: (): void => setFullscreen(!fullscreen),
      n: (): void => playNeighbour(1),
      s: skipSegment,
      ArrowLeft: (): void => seekBy(-SEEK_STEP_SECONDS),
      ArrowRight: (): void => seekBy(SEEK_STEP_SECONDS),
      ArrowUp: (): void => volumeBy(VOLUME_STEP),
      ArrowDown: (): void => volumeBy(-VOLUME_STEP),
      Escape: escape,
    };
    const action: (() => void) | undefined = actions[event.key];
    // Space and arrows on a focused button or slider keep their native meaning.
    const onControl: boolean = event.target instanceof HTMLButtonElement || event.target instanceof HTMLInputElement;
    if (action !== undefined && !(onControl && event.key !== "Escape")) {
      event.preventDefault();
      action();
      wake();
    }
  }

  seek.addEventListener("input", (): void => {
    seeking = true;
    paint(seek);
    showTime(Number(seek.value), Number(seek.max));
  });
  seek.addEventListener("change", (): void => {
    seeking = false;
    send({ type: "seek", seconds: Number(seek.value) });
  });
  // Pointer, not mouse: a finger dragging the seek bar moves the tip too.
  seekWrap.addEventListener("pointermove", (event: PointerEvent): void => {
    const box: DOMRect = seek.getBoundingClientRect();
    const fraction: number = box.width > 0 ? (event.clientX - box.left) / box.width : 0;
    seekTip.textContent = formatClock(seekTimeAt(fraction, Number(seek.max)));
    seekTip.style.setProperty("--x", `${Math.min(box.width, Math.max(0, event.clientX - box.left))}px`);
  });
  volume.addEventListener("input", (): void => {
    paint(volume);
    send({ type: "setVolume", volume: Number(volume.value) });
    if (state !== null && state.muted) {
      send({ type: "toggleMute" });
    }
  });
  surface.addEventListener("dblclick", (): void => setFullscreen(!fullscreen));
  if (video === null) {
    surface.addEventListener("click", togglePause);
    root.addEventListener("mousemove", wake);
  } else {
    // Touch has no hover: a tap on the picture shows or hides the controls, one on them keeps them.
    surface.addEventListener("click", toggleControls);
    root.addEventListener("pointerdown", (event: PointerEvent): void => {
      if (event.target !== surface) {
        wake();
      }
    });
    document.addEventListener("fullscreenchange", syncFullscreen);
    video.addEventListener("webkitendfullscreen", syncFullscreen);
  }
  document.addEventListener("keydown", onKey);
  // A mouse click must not leave focus on a button, or the arrow keys would stop seeking.
  // Keyboard users keep their focus; sliders keep it too, so a drag still ends with its change.
  root.addEventListener("pointerup", (event: PointerEvent): void => {
    const focused: Element | null = document.activeElement;
    if (event.pointerType === "mouse" && focused instanceof HTMLButtonElement && root.contains(focused)) {
      focused.blur();
    }
  });

  root.replaceChildren(
    ...(video === null ? [] : [video]),
    surface,
    cover,
    status,
    flash,
    upNext,
    skipButton,
    draggable(
      h(
        "header",
        "player-bar player-top",
        iconButton("back", "Stop and go back (Esc)", stop),
        draggable(title),
        draggable(h("span", "spacer")),
        windowControls(),
      ),
    ),
    h(
      "footer",
      "player-bar player-bottom",
      h("div", "player-seek", time, seekWrap, total),
      h(
        "div",
        "player-row",
        previousButton,
        iconButton("rewind", "Back 10 seconds (←)", (): void => seekBy(-SEEK_STEP_SECONDS)),
        playButton,
        iconButton("forward", "Forward 10 seconds (→)", (): void => seekBy(SEEK_STEP_SECONDS)),
        nextButton,
        h("span", "spacer"),
        chapters.element,
        speed.element,
        audio.element,
        subtitles.element,
        h("div", "volume-group", muteButton, volume),
        fullscreenButton,
      ),
    ),
  );

  void api.onPlayerState(draw);
  void api.onPlayerClosed((closed: PlaybackClosed): void => {
    // Only a file that played to its end leads to the next one; a stop is a stop.
    const next: string | null = closed.ended && closed.error === null ? neighbour(1) : null;
    const wasAudio: boolean = now !== null && now.audioOnly;
    onClosed(closed);
    if (next === null || !loadPrefs().autoplayNext) {
      hide();
      return;
    }
    // The video is gone and the window is see-through: stay opaque in between.
    root.classList.add("loading");
    reset();
    // Songs and lists follow on without a pause; episodes leave time to say no.
    if (wasAudio || queue.length > 0) {
      playItem(next, queue);
    } else {
      startCountdown(next);
    }
  });

  return {
    open(): void {
      reset();
      title.textContent = "";
      status.hidden = false;
      audio.setItems([], 2);
      subtitles.setItems([], 2);
      chapters.setItems([], 2);
      seek.value = "0";
      paint(seek);
      showTime(0, 0);
      root.classList.add("loading");
      root.hidden = false;
      document.documentElement.classList.add("playing");
      wake();
    },
    close: hide,
    started(info: NowPlaying, list: readonly string[]): void {
      now = info;
      queue = list;
      previousButton.disabled = neighbour(-1) === null;
      nextButton.disabled = neighbour(1) === null;
      root.classList.toggle("audio", info.audioOnly);
      cover.hidden = !(info.audioOnly && info.posterUrl !== null);
      if (info.posterUrl !== null) {
        cover.src = info.posterUrl;
      }
      // Mobile browsers only allow fullscreen from a tap: the setting is desktop only.
      if (loadPrefs().startFullscreen && !fullscreen && !info.audioOnly && video === null) {
        setFullscreen(true);
      }
    },
  };
}
