// The settings page: playback preferences, Discord, and the saved accounts.

import * as api from "./api.ts";
import { button, h } from "./dom.ts";
import { errorMessage } from "./format.ts";
import { loadPrefs, savePrefs, type Prefs } from "./prefs.ts";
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
        "Picking a track in the player updates this.",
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
      row(
        "Start videos in fullscreen",
        "Leave fullscreen with F or Esc.",
        onOff("Start videos in fullscreen", prefs.startFullscreen, (next: boolean): void => {
          savePrefs({ startFullscreen: next });
        }),
      ),
    ),
    h(
      "section",
      "settings-group",
      h("h2", "", "Discord"),
      row(
        "Show what I am watching",
        "Appears on your Discord profile while a video plays.",
        onOff("Show what I am watching on Discord", prefs.discord, (next: boolean): void => {
          savePrefs({ discord: next });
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
        "Add an account",
        "Another user or another server. Up to five are kept on this PC.",
        button("button", (): void => context.addAccount(), "Add"),
      ),
    ),
  );
}
