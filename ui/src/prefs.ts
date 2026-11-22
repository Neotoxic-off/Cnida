// What the user chose in the settings. Kept on this PC, never sent to the server.

export interface Prefs {
  /** Language code of the audio to pick when a file offers it; empty for no preference. */
  readonly audioLang: string;
  /** Language code of the subtitles to pick, `off` for none, empty for no preference. */
  readonly subtitleLang: string;
  readonly startFullscreen: boolean;
  readonly autoplayNext: boolean;
  /** Named apart from the old `discord`, saved as on by default: everyone starts off once. */
  readonly discordOptIn: boolean;
  /** Name of the theme (layout, shapes, surfaces); see the `data-theme` rules in style.css. */
  readonly theme: string;
  /** Name of the colour; see the `data-colour` rules in style.css. */
  readonly colour: string;
}

const KEY: string = "gellyfin-prefs";
const DEFAULTS: Prefs = {
  audioLang: "",
  subtitleLang: "",
  startFullscreen: false,
  autoplayNext: true,
  discordOptIn: false,
  theme: "aurora",
  colour: "red",
};

export function loadPrefs(): Prefs {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return typeof stored === "object" && stored !== null ? { ...DEFAULTS, ...stored } : DEFAULTS;
  } catch {
    // Unreadable or unavailable storage: the defaults still give a working app.
    return DEFAULTS;
  }
}

export function savePrefs(change: Partial<Prefs>): Prefs {
  const next: Prefs = { ...loadPrefs(), ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Not saved: the app keeps working, and the next load reads what storage still holds.
  }
  return next;
}
