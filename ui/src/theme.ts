// The look of the app: a theme (layout, shapes, surfaces) and a colour. Either can be
// tried on the whole app before it is kept.

import { button, h } from "./dom.ts";
import { loadPrefs, savePrefs, type Prefs } from "./prefs.ts";

export interface Look {
  readonly theme: string;
  readonly colour: string;
}

/** Theme names as style.css knows them, with what the user reads. */
export const THEMES: readonly (readonly [name: string, label: string, detail: string])[] = [
  ["aurora", "Aurora", "Glass panels, floating dock, soft lights"],
  ["cinema", "Cinema", "Pure black, tabs in the top bar, sharp corners"],
  ["studio", "Studio", "Side menu, flat solid panels"],
  ["poster", "Poster", "Thick outlines, square shapes, capitals"],
  ["noir", "Noir", "Serif titles, hairlines, an editorial page"],
  ["neon", "Neon", "Night arcade: glowing edges on a grid"],
  ["paper", "Paper", "Light theme; pictures and player stay dark"],
  ["terminal", "Terminal", "One typeface, one colour, straight lines"],
];

export const COLOURS: readonly (readonly [name: string, label: string])[] = [
  ["red", "Red"],
  ["violet", "Violet"],
  ["blue", "Blue"],
  ["green", "Green"],
  ["pink", "Pink"],
  ["teal", "Teal"],
  ["gold", "Gold"],
  ["white", "White"],
];

/** Sent on `document` whenever the look on screen changes. */
export const LOOK_CHANGED: string = "gellyfin-look";

let preview: Look | null = null;
let bar: HTMLElement | null = null;
let barText: HTMLElement | null = null;

/** `name` when `list` still offers it, else the first entry: a saved name may be renamed or removed. */
function listedOr(name: string, list: readonly (readonly [string, ...string[]])[]): string {
  const known: boolean = list.some((entry: readonly [string, ...string[]]): boolean => entry[0] === name);
  return known ? name : (list[0]?.[0] ?? name);
}

/** The saved look, with unknown names replaced so a matching style rule always exists. */
export function knownLook(look: Look): Look {
  return { theme: listedOr(look.theme, THEMES), colour: listedOr(look.colour, COLOURS) };
}

function saved(): Look {
  const prefs: Prefs = loadPrefs();
  return knownLook({ theme: prefs.theme, colour: prefs.colour });
}

/** The look on screen: the one being tried, else the saved one. */
export function currentLook(): Look {
  return preview ?? saved();
}

function show(look: Look): void {
  document.documentElement.dataset["theme"] = look.theme;
  document.documentElement.dataset["colour"] = look.colour;
  document.dispatchEvent(new Event(LOOK_CHANGED));
}

/** Dresses the app in the saved look; called once at launch. */
export function applySavedLook(): void {
  show(saved());
}

function labelOf(table: readonly (readonly string[])[], name: string): string {
  return table.find((entry: readonly string[]): boolean => entry[0] === name)?.[1] ?? name;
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

/** Tries a theme or a colour on the whole app. Nothing is kept until the user applies it. */
export function previewLook(change: Partial<Look>): void {
  const next: Look = { ...currentLook(), ...change };
  const stored: Look = saved();
  if (next.theme === stored.theme && next.colour === stored.colour) {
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
    barText.textContent = `Preview: ${labelOf(THEMES, next.theme)}, ${labelOf(COLOURS, next.colour)}`;
  }
  bar.hidden = false;
  show(next);
}
