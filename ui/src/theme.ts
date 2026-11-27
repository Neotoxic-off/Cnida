// The look of the app: one theme, after ElegantFin, in a colour that can be tried on the
// whole app before it is kept.

import { button, h } from "./dom.ts";
import { loadPrefs, savePrefs, type Prefs } from "./prefs.ts";

export interface Look {
  readonly colour: string;
}

/** Colour names as style.css knows them, with what the user reads. */
export const COLOURS: readonly (readonly [name: string, label: string])[] = [
  ["indigo", "Indigo"],
  ["red", "Red"],
  ["blue", "Blue"],
  ["green", "Green"],
  ["pink", "Pink"],
  ["teal", "Teal"],
  ["gold", "Gold"],
  ["white", "White"],
];

/** Sent on `document` whenever the look on screen changes. */
export const LOOK_CHANGED: string = "cnida-look";

let preview: Look | null = null;
let bar: HTMLElement | null = null;
let barText: HTMLElement | null = null;

/** The saved look, with an unknown colour replaced by the first one: a saved name may be renamed or removed. */
export function knownLook(look: Look): Look {
  const known: boolean = COLOURS.some(([name]: readonly [string, string]): boolean => name === look.colour);
  return known ? look : { colour: COLOURS[0]?.[0] ?? look.colour };
}

function saved(): Look {
  const prefs: Prefs = loadPrefs();
  return knownLook({ colour: prefs.colour });
}

/** The look on screen: the one being tried, else the saved one. */
export function currentLook(): Look {
  return preview ?? saved();
}

function show(look: Look): void {
  document.documentElement.dataset["colour"] = look.colour;
  document.dispatchEvent(new Event(LOOK_CHANGED));
}

/** Dresses the app in the saved look; called once at launch. */
export function applySavedLook(): void {
  show(saved());
}

function labelOf(name: string): string {
  return COLOURS.find(([entry]: readonly [string, string]): boolean => entry === name)?.[1] ?? name;
}

function endPreview(keep: boolean): void {
  if (keep && preview !== null) {
    savePrefs(preview);
  }
  preview = null;
  if (bar !== null) {
    bar.hidden = true;
  }
  show(saved());
}

/** Tries a colour on the whole app. Nothing is kept until the user applies it. */
export function previewLook(next: Look): void {
  if (next.colour === saved().colour) {
    endPreview(false);
    return;
  }
  preview = next;
  if (bar === null) {
    barText = h("span", "");
    bar = h(
      "div",
      "preview-bar",
      barText,
      button("button primary", (): void => endPreview(true), "Apply"),
      button("button", (): void => endPreview(false), "Cancel"),
    );
    bar.setAttribute("role", "status");
    document.body.append(bar);
  }
  if (barText !== null) {
    barText.textContent = `Preview: ${labelOf(next.colour)}`;
  }
  bar.hidden = false;
  show(next);
}
