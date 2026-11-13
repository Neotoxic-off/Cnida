// The player overlay: controls drawn over the video that libmpv renders under the page.

import * as api from "./api.ts";
import { draggable, windowControls } from "./chrome.ts";
import { button, h, icon, iconButton, setIcon, type IconName } from "./dom.ts";
import { errorMessage, formatClock, seekTimeAt, trackSignature, tracksOfKind } from "./format.ts";
import type { PlaybackClosed, PlayerAction, PlayerState, Track, TrackKind } from "./types.ts";

const HIDE_CONTROLS_AFTER_MS: number = 3000;
const SEEK_STEP_SECONDS: number = 10;
const VOLUME_STEP: number = 5;

export interface PlayerView {
  /** Shows the overlay while the player loads. */
  open(): void;
  /** Hides the overlay; used when playback could not even start. */
  close(): void;
}

interface MenuItem {
  readonly label: string;
  readonly selected: boolean;
  readonly choose: () => void;
}

/** A button that opens a list of choices above itself. */
interface Menu {
  readonly element: HTMLElement;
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

  function setOpen(open: boolean): void {
    panel.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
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
): PlayerView {
  let state: PlayerState | null = null;
  let seeking: boolean = false;
  let fullscreen: boolean = false;
  let signature: string = "";
  let hideTimer: number = 0;

  function send(action: PlayerAction): void {
    api.playerCommand(action).catch((error: unknown): void => notify(errorMessage(error)));
  }

  function stop(): void {
    root.classList.add("loading");
    api.stopPlayback().catch((error: unknown): void => notify(errorMessage(error)));
  }

  function setFullscreen(next: boolean): void {
    fullscreen = next;
    setIcon(fullscreenButton, next ? "exitFullscreen" : "fullscreen", next ? "Exit fullscreen (F)" : "Fullscreen (F)");
    api.setFullscreen(next).catch((error: unknown): void => notify(errorMessage(error)));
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

  const title: HTMLElement = h("span", "player-title");
  const status: HTMLElement = h("div", "player-status", h("span", "spinner"));
  status.setAttribute("role", "status");
  status.setAttribute("aria-label", "Loading");
  const flash: HTMLElement = h("div", "player-flash");
  const surface: HTMLElement = h("div", "player-surface");
  const playButton: HTMLButtonElement = iconButton("pause", "Pause (Space)", togglePause);
  playButton.classList.add("large");
  const muteButton: HTMLButtonElement = iconButton("volume", "Mute (M)", (): void => send({ type: "toggleMute" }));
  const fullscreenButton: HTMLButtonElement = iconButton("fullscreen", "Fullscreen (F)", (): void =>
    setFullscreen(!fullscreen),
  );
  const time: HTMLElement = h("span", "player-time", "0:00");
  const total: HTMLElement = h("span", "player-time muted", "0:00");
  const seek: HTMLInputElement = range("seek", "Seek");
  const seekTip: HTMLElement = h("span", "seek-tip");
  const seekWrap: HTMLElement = h("div", "seek-wrap", seek, seekTip);
  const volume: HTMLInputElement = range("volume", "Volume");
  volume.max = "100";
  const audio: Menu = createMenu("audio", "Audio");
  const subtitles: Menu = createMenu("captions", "Subtitles");

  function showTime(position: number, duration: number): void {
    time.textContent = formatClock(position);
    total.textContent = formatClock(duration);
  }

  function wake(): void {
    root.classList.remove("idle");
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout((): void => {
      // Controls stay while paused, while dragging, and while a menu is open.
      const busy: boolean = state === null || state.paused || seeking || audio.isOpen() || subtitles.isOpen();
      root.classList.toggle("idle", !busy);
    }, HIDE_CONTROLS_AFTER_MS);
  }

  function trackItems(tracks: readonly Track[], kind: TrackKind): MenuItem[] {
    return tracksOfKind(tracks, kind).map(
      (track: Track): MenuItem => ({
        label: track.label,
        selected: track.selected,
        choose: (): void =>
          send(kind === "audio" ? { type: "selectAudio", id: track.id } : { type: "selectSubtitle", id: track.id }),
      }),
    );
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
    const nextSignature: string = trackSignature(next.tracks);
    // Rebuilding on every tick would reset a menu the user is reading.
    if (nextSignature !== signature) {
      signature = nextSignature;
      const subtitleItems: MenuItem[] = trackItems(next.tracks, "subtitle");
      const off: MenuItem = {
        label: "Off",
        selected: !subtitleItems.some((item: MenuItem): boolean => item.selected),
        choose: (): void => send({ type: "selectSubtitle", id: null }),
      };
      // One audio track is no choice; "Off" alone means there is nothing to turn on.
      audio.setItems(trackItems(next.tracks, "audio"), 2);
      subtitles.setItems([off, ...subtitleItems], 2);
    }
  }

  function hide(): void {
    root.hidden = true;
    root.classList.remove("idle", "paused", "loading");
    document.documentElement.classList.remove("playing");
    window.clearTimeout(hideTimer);
    audio.close();
    subtitles.close();
    state = null;
    signature = "";
    if (fullscreen) {
      setFullscreen(false);
    }
  }

  function escape(): void {
    if (audio.isOpen() || subtitles.isOpen()) {
      audio.close();
      subtitles.close();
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
  seekWrap.addEventListener("mousemove", (event: MouseEvent): void => {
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
  surface.addEventListener("click", togglePause);
  surface.addEventListener("dblclick", (): void => setFullscreen(!fullscreen));
  root.addEventListener("mousemove", wake);
  document.addEventListener("keydown", onKey);

  root.replaceChildren(
    surface,
    status,
    flash,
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
        iconButton("rewind", "Back 10 seconds (←)", (): void => seekBy(-SEEK_STEP_SECONDS)),
        playButton,
        iconButton("forward", "Forward 10 seconds (→)", (): void => seekBy(SEEK_STEP_SECONDS)),
        h("span", "spacer"),
        audio.element,
        subtitles.element,
        h("div", "volume-group", muteButton, volume),
        fullscreenButton,
      ),
    ),
  );

  void api.onPlayerState(draw);
  void api.onPlayerClosed((closed: PlaybackClosed): void => {
    hide();
    onClosed(closed);
  });

  return {
    open(): void {
      title.textContent = "";
      status.hidden = false;
      audio.setItems([], 2);
      subtitles.setItems([], 2);
      seek.value = "0";
      paint(seek);
      showTime(0, 0);
      root.classList.add("loading");
      root.hidden = false;
      document.documentElement.classList.add("playing");
      wake();
    },
    close: hide,
  };
}
