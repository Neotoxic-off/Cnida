// What the user chose in the settings. Kept on this PC, never sent to the server.

export interface Languages {
  /** Language code of the audio to pick when a file offers it; empty for no preference. */
  readonly audioLang: string;
  /** Language code of the subtitles to pick, `off` for none, empty for no preference. */
  readonly subtitleLang: string;
}

type ShowLanguages = Readonly<Record<string, Partial<Languages> | undefined>>;

export interface Prefs extends Languages {
  /** Choices made in the player for one show, by series id; they win over the settings. */
  readonly showLanguages: ShowLanguages;
  readonly startFullscreen: boolean;
  readonly autoplayNext: boolean;
  /** Named apart from the old `discord`, saved as on by default: everyone starts off once. */
  readonly discordOptIn: boolean;
  /** Name of the colour; see the `data-colour` rules in style.css. */
  readonly colour: string;
}

// The app's former name: saved preferences live under it, so it stays.
const KEY: string = "gellyfin-prefs";
const DEFAULTS: Prefs = {
  audioLang: "",
  subtitleLang: "",
  showLanguages: {},
  startFullscreen: false,
  autoplayNext: true,
  discordOptIn: false,
  colour: "indigo",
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

/** The per-show choices; read from storage, so an older or damaged save may hold anything. */
function showsOf(prefs: Prefs): ShowLanguages {
  const shows: unknown = prefs.showLanguages;
  return typeof shows === "object" && shows !== null ? (shows as ShowLanguages) : {};
}

/** The languages to pick for an item of `seriesId`: the show's own choices over the settings. */
export function languagesFor(prefs: Prefs, seriesId: string | null): Languages {
  const show: Partial<Languages> | undefined = seriesId === null ? undefined : showsOf(prefs)[seriesId];
  return {
    audioLang: show?.audioLang ?? prefs.audioLang,
    subtitleLang: show?.subtitleLang ?? prefs.subtitleLang,
  };
}

/** The change that keeps `choice` for `seriesId`, next to the choices of other shows. */
export function withShowLanguage(
  prefs: Prefs,
  seriesId: string,
  choice: Partial<Languages>,
): Pick<Prefs, "showLanguages"> {
  const shows: ShowLanguages = showsOf(prefs);
  return { showLanguages: { ...shows, [seriesId]: { ...shows[seriesId], ...choice } } };
}
