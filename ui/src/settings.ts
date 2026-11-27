// The settings page: playback preferences, Discord, and the saved accounts.

import * as api from "./api.ts";
import { isMobile } from "./chrome.ts";
import { button, h } from "./dom.ts";
import { errorMessage } from "./format.ts";
import { loadPrefs, savePrefs, type Prefs } from "./prefs.ts";
import { COLOURS, currentLook, LOOK_CHANGED, previewLook, type Look } from "./theme.ts";
import type { AccountInfo, AppContext } from "./types.ts";

/** Language codes as video files carry them, with the name shown to the user. */
const LANGUAGES: readonly (readonly [string, string])[] = [
  ["eng", "English"],
  ["fre", "French"],
  ["ger", "German"],
  ["spa", "Spanish"],
  ["ita", "Italian"],
  ["por", "Portuguese"],
  ["jpn", "Japanese"],
  ["kor", "Korean"],
  ["chi", "Chinese"],
  ["rus", "Russian"],
];

/** Marks the look of the latest settings page; earlier pages are gone and need no update. */
let markLook: () => void = (): void => {};
// The preview can end from its bar, on any page: keep the marks in step with the screen.
document.addEventListener(LOOK_CHANGED, (): void => markLook());

/** Colour swatches. Picking one tries it on the whole app first. */
function appearance(): HTMLElement {
  const swatches: HTMLButtonElement[] = COLOURS.map(([name, label]: readonly [string, string]): HTMLButtonElement => {
    const swatch: HTMLButtonElement = button("swatch", (): void => previewLook({ colour: name }));
    swatch.dataset["colour"] = name;
    swatch.title = label;
    swatch.setAttribute("aria-label", label);
    return swatch;
  });

  function mark(): void {
    const look: Look = currentLook();
    for (const swatch of swatches) {
      swatch.setAttribute("aria-pressed", String(swatch.dataset["colour"] === look.colour));
    }
  }
  mark();
  markLook = mark;

  return h(
    "section",
    "settings-group",
    h("h2", "", "Appearance"),
    h("p", "muted", "Pick a colour to try it on the whole app, then apply or cancel."),
    row("Colour", "Used for buttons, selections and highlights.", h("div", "swatches", ...swatches)),
  );
}

const NO_PREFERENCE: readonly [string, string] = ["", "No preference"];

function row(label: string, detail: string, control: HTMLElement): HTMLElement {
  return h(
    "div",
    "settings-row",
    h("div", "", h("p", "settings-label", label), h("p", "muted", detail)),
    control,
  );
}

function languageSelect(
  label: string,
  current: string,
  extra: readonly (readonly [string, string])[],
  onChange: (value: string) => void,
): HTMLSelectElement {
  const select: HTMLSelectElement = h("select", "input select");
  select.setAttribute("aria-label", label);
  for (const [value, name] of [NO_PREFERENCE, ...extra, ...LANGUAGES]) {
    const option: HTMLOptionElement = h("option", "", name);
    option.value = value;
    select.append(option);
  }
  select.value = current;
  select.addEventListener("change", (): void => onChange(select.value));
  return select;
}

function onOff(label: string, initial: boolean, onChange: (next: boolean) => void): HTMLButtonElement {
  let on: boolean = initial;
  const element: HTMLButtonElement = button("button", (): void => {
    on = !on;
    draw();
    onChange(on);
  });
  function draw(): void {
    element.setAttribute("aria-pressed", String(on));
    element.setAttribute("aria-label", label);
    element.textContent = on ? "On" : "Off";
  }
  draw();
  return element;
}

function accountRow(context: AppContext, account: AccountInfo, index: number): HTMLElement {
  const control: HTMLElement =
    index === 0
      ? h("span", "count", "In use")
      : button("button", (): void => context.switchAccount(index), "Switch");
  return row(account.userName, account.serverName, control);
}

export async function settingsView(context: AppContext): Promise<HTMLElement> {
  const prefs: Prefs = loadPrefs();
  const accounts: AccountInfo[] = await api.accounts();
  return h(
    "div",
    "page settings",
    h("div", "page-head", h("h1", "", "Settings")),
    appearance(),
    h(
      "section",
      "settings-group",
      h("h2", "", "Playback"),
      row(
        "Audio language",
        "Chosen automatically when a video has it.",
        languageSelect("Audio language", prefs.audioLang, [], (value: string): void => {
          savePrefs({ audioLang: value });
        }),
      ),
      row(
        "Subtitles",
        "A track picked in the player is kept for that show only.",
        languageSelect("Subtitles", prefs.subtitleLang, [["off", "Off"]], (value: string): void => {
          savePrefs({ subtitleLang: value });
        }),
      ),
      row(
        "Play the next episode automatically",
        "After a 10 second countdown you can cancel.",
        onOff("Play the next episode automatically", prefs.autoplayNext, (next: boolean): void => {
          savePrefs({ autoplayNext: next });
        }),
      ),
      // Mobile browsers only allow fullscreen from a tap.
      isMobile()
        ? null
        : row(
            "Start videos in fullscreen",
            "Leave fullscreen with F or Esc.",
            onOff("Start videos in fullscreen", prefs.startFullscreen, (next: boolean): void => {
              savePrefs({ startFullscreen: next });
            }),
          ),
    ),
    // The Discord app runs on desktops only.
    isMobile()
      ? null
      : h(
          "section",
          "settings-group",
          h("h2", "", "Discord"),
          row(
            "Show what I am watching",
            "Appears on your Discord profile while a video plays. With an https server, the poster link shows its address.",
            onOff("Show what I am watching on Discord", prefs.discordOptIn, (next: boolean): void => {
              savePrefs({ discordOptIn: next });
              api.setDiscordEnabled(next).catch((error: unknown): void => context.notify(errorMessage(error)));
            }),
          ),
        ),
    h(
      "section",
      "settings-group",
      h("h2", "", "Accounts"),
      ...accounts.map((account: AccountInfo, index: number): HTMLElement => accountRow(context, account, index)),
      row(
        "Sign out",
        `Ends the session of ${context.session.userName} on this PC.`,
        button("button", (): void => context.signOut(), "Sign out"),
      ),
      row(
        "Add an account",
        "Another user or another server. Up to five are kept on this PC.",
        button("button", (): void => context.addAccount(), "Add"),
      ),
    ),
  );
}
