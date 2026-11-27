// The pages of the app. Each builds its DOM from data fetched through the typed API.

import * as api from "./api.ts";
import { artwork, cards, emptyState, fadeImage, grid, row, skeletonCards } from "./cards.ts";
import { arrowNavigation, button, h, icon, iconButton, type IconName } from "./dom.ts";
import {
  canResume,
  cardSubtitle,
  cardTitle,
  episodeCode,
  errorMessage,
  formatClock,
  formatRuntime,
  imageUrl,
  imageWidth,
  isPlayable,
  isShownLibrary,
  personImageUrl,
  pickSpotlight,
  firstRegularSeason,
  seasonIndex,
  ticksToSeconds,
} from "./format.ts";
import { settingsView } from "./settings.ts";
import { statLine, statsView } from "./stats.ts";
import type {
  AppContext,
  CardShape,
  ItemsPage,
  LibraryFilters,
  LibraryQuery,
  LibrarySort,
  MediaItem,
  Person,
  Route,
  Spotlight,
  UserData,
} from "./types.ts";

const SORTS: readonly (readonly [LibrarySort, string])[] = [
  ["name", "Name"],
  ["added", "Date added"],
  ["released", "Release date"],
  ["rating", "Rating"],
];

const RATINGS: readonly (readonly [number, string])[] = [
  [6, "6 and up"],
  [7, "7 and up"],
  [8, "8 and up"],
];

const BACKDROP_WIDTH: number = 1280;
const PORTRAIT_WIDTH: number = 208;
/** Past this many, a cast list is a wall of strangers. */
const MAX_PEOPLE: number = 30;

/** A dropdown whose first entry means "no filter". */
function choice<T>(
  label: string,
  everything: string,
  options: readonly (readonly [T, string])[],
  onChange: (value: T | null) => void,
): HTMLSelectElement {
  const select: HTMLSelectElement = h("select", "input select");
  select.setAttribute("aria-label", label);
  select.append(
    h("option", "", everything),
    ...options.map((option: readonly [T, string]): HTMLOptionElement => h("option", "", option[1])),
  );
  select.addEventListener("change", (): void => {
    const chosen: readonly [T, string] | undefined = options[select.selectedIndex - 1];
    onChange(chosen === undefined ? null : chosen[0]);
  });
  return select;
}

/** Shows `value` as the picked entry of a `choice` select; `null` picks the first, "all" entry. */
function showChoice<T>(select: HTMLSelectElement, options: readonly (readonly [T, string])[], value: T | null): void {
  select.selectedIndex = options.findIndex((option: readonly [T, string]): boolean => option[0] === value) + 1;
}

/** Starts playing `ids` in order, from the first one. */
function playQueue(context: AppContext, ids: readonly string[]): void {
  const first: string | undefined = ids[0];
  if (first === undefined) {
    context.notify("Nothing to play here.", "info");
  } else {
    context.play(first, false, { queue: ids });
  }
}

/** Plays what a library, a show or a collection holds, in an order the server draws. */
function shuffle(context: AppContext, parentId: string): void {
  api
    .shuffled(parentId)
    .then((items: MediaItem[]): void => playQueue(context, items.map((item: MediaItem): string => item.id)))
    .catch((error: unknown): void => context.notify(errorMessage(error)));
}

function backdropUrl(context: AppContext, item: MediaItem): string | null {
  return item.backdropImageTags.length === 0
    ? null
    : imageUrl(context.session.serverUrl, item, "wide", imageWidth(BACKDROP_WIDTH, window.devicePixelRatio));
}

function playLabel(item: MediaItem): string {
  return canResume(item)
    ? `Resume from ${formatClock(ticksToSeconds(item.userData.playbackPositionTicks))}`
    : "Play";
}

function metaLine(item: MediaItem): string {
  const parts: (string | null)[] = [
    episodeCode(item),
    item.productionYear === null ? null : String(item.productionYear),
    formatRuntime(item.runTimeTicks),
    item.officialRating,
    item.communityRating === null ? null : `★ ${item.communityRating.toFixed(1)}`,
  ];
  return parts.filter((part: string | null): part is string => part !== null).join("  ·  ");
}

/** The large banner at the top of the home page. */
function spotlight(context: AppContext, featured: Spotlight): HTMLElement {
  const item: MediaItem = featured.item;
  const banner: HTMLElement = h("section", "spotlight");
  const backdrop: string | null = backdropUrl(context, item);
  if (backdrop !== null) {
    banner.append(fadeImage(backdrop, "spotlight-backdrop"));
  }
  const subtitle: string = cardSubtitle(item);
  banner.append(
    h(
      "div",
      "spotlight-content",
      h("span", "eyebrow", featured.label),
      h("h1", "spotlight-title", cardTitle(item)),
      subtitle === "" ? null : h("p", "spotlight-meta", subtitle),
      h("p", "spotlight-overview", item.overview ?? ""),
      h(
        "div",
        "actions",
        isPlayable(item)
          ? button("button primary large", (): void => context.play(item.id, true), icon("play"), playLabel(item))
          : null,
        button(
          "button large",
          (): void => context.navigate({ name: "item", id: item.id }),
          icon("info"),
          "Details",
        ),
      ),
    ),
  );
  return banner;
}

export async function homeView(context: AppContext): Promise<HTMLElement> {
  const [libraries, resume, next, recent]: [MediaItem[], MediaItem[], MediaItem[], MediaItem[]] =
    await Promise.all([api.views(), api.resumeItems(), api.nextUp(), api.latest()]);
  const featured: Spotlight | null = pickSpotlight(resume, recent);
  const page: HTMLElement = h(
    "div",
    "page home",
    featured === null ? null : spotlight(context, featured),
    // What the user was watching comes first, as in Jellyfin.
    row(context, "Continue watching", resume, "wide"),
    row(context, "Next up", next, "wide"),
    row(context, "My Media", libraries.filter(isShownLibrary), "wide"),
    row(context, "Recently added", recent, "poster"),
    statLine(context),
  );
  if (page.childElementCount === 0) {
    page.append(emptyState("Nothing here yet", "This server has no video library you can access."));
  }
  return page;
}

const DEFAULT_QUERY: LibraryQuery = { sort: "name", unwatched: false, genre: null, year: null, minRating: null };

/** Sort and filters per library, kept while the app runs: watching something rebuilds the page. */
const libraryQueries: Map<string, LibraryQuery> = new Map<string, LibraryQuery>();

export async function libraryView(
  context: AppContext,
  libraryId: string,
  title: string,
): Promise<HTMLElement> {
  let query: LibraryQuery = libraryQueries.get(libraryId) ?? DEFAULT_QUERY;
  let paging: IntersectionObserver | null = null;
  const count: HTMLElement = h("span", "count", "");
  const body: HTMLElement = h("div", "library-body");

  function reload(next: LibraryQuery): void {
    query = next;
    libraryQueries.set(libraryId, next);
    load().catch((error: unknown): void => context.notify(errorMessage(error)));
  }

  const sort: HTMLSelectElement = h("select", "input select");
  sort.setAttribute("aria-label", "Sort by");
  for (const [value, label] of SORTS) {
    const option: HTMLOptionElement = h("option", "", label);
    option.value = value;
    sort.append(option);
  }
  sort.addEventListener("change", (): void => {
    const chosen: readonly [LibrarySort, string] | undefined = SORTS[sort.selectedIndex];
    if (chosen !== undefined) {
      reload({ ...query, sort: chosen[0] });
    }
  });
  const unwatched: HTMLButtonElement = button("button", (): void => {
    reload({ ...query, unwatched: !query.unwatched });
    unwatched.setAttribute("aria-pressed", String(query.unwatched));
  }, "Unwatched");
  // A library opened again shows the sort and filters it was left with.
  sort.selectedIndex = SORTS.findIndex((entry: readonly [LibrarySort, string]): boolean => entry[0] === query.sort);
  unwatched.setAttribute("aria-pressed", String(query.unwatched));

  const [filters]: [LibraryFilters, void] = await Promise.all([
    // A library that cannot list its genres can still be browsed.
    api.libraryFilters(libraryId).catch((): LibraryFilters => ({ genres: [], years: [] })),
    load(),
  ]);
  const genres: (readonly [string, string])[] = filters.genres.map(
    (name: string): readonly [string, string] => [name, name],
  );
  const genre: HTMLSelectElement = choice("Genre", "All genres", genres, (value: string | null): void =>
    reload({ ...query, genre: value }),
  );
  const years: (readonly [number, string])[] = [...filters.years]
    .sort((a: number, b: number): number => b - a)
    .map((value: number): readonly [number, string] => [value, String(value)]);
  const year: HTMLSelectElement = choice("Year", "All years", years, (value: number | null): void =>
    reload({ ...query, year: value }),
  );
  const rating: HTMLSelectElement = choice("Rating", "Any rating", RATINGS, (value: number | null): void =>
    reload({ ...query, minRating: value }),
  );
  // A genre or year saved earlier may be gone from the library: drop it instead of filtering on it unseen.
  const keptGenre: string | null = query.genre !== null && filters.genres.includes(query.genre) ? query.genre : null;
  const keptYear: number | null = query.year !== null && filters.years.includes(query.year) ? query.year : null;
  if (keptGenre !== query.genre || keptYear !== query.year) {
    reload({ ...query, genre: keptGenre, year: keptYear });
  }
  showChoice(genre, genres, query.genre);
  showChoice(year, years, query.year);
  showChoice(rating, RATINGS, query.minRating);
  genre.hidden = filters.genres.length === 0;
  year.hidden = filters.years.length === 0;
  return h(
    "div",
    "page",
    h(
      "div",
      "library-head",
      h(
        "div",
        "page-head",
        h("h1", "", title),
        count,
        h("span", "spacer"),
        button("button", (): void => shuffle(context, libraryId), icon("shuffle"), "Shuffle"),
      ),
      h("div", "filters", sort, genre, year, rating, unwatched),
    ),
    body,
  );

  /** Shows the first page for the current sort and filter; the rest loads on scroll. */
  async function load(): Promise<void> {
    paging?.disconnect();
    const current: LibraryQuery = query;
    const first: ItemsPage = await api.libraryItems(libraryId, current, 0);
    // The sort or filter changed again while this was loading.
    if (current !== query) {
      return;
    }
    count.textContent = String(first.totalRecordCount);
    if (first.items.length === 0) {
      body.replaceChildren(
        emptyState(
          "Nothing to show",
          current.unwatched ? "Everything here is watched." : "No movies or shows were found here.",
        ),
      );
      return;
    }
    const list: HTMLUListElement = grid(context, first.items, "poster");
    const sentinel: HTMLElement = h("div", "sentinel");
    body.replaceChildren(list, sentinel);
    watchEnd(current, first, list, sentinel);
  }

  /** Loads the next page each time the end of the grid comes into view. */
  function watchEnd(current: LibraryQuery, first: ItemsPage, list: HTMLUListElement, sentinel: HTMLElement): void {
    let loaded: number = first.items.length;
    let loading: boolean = false;

    // Reaching the end of the grid loads the next page; no button to press.
    const observer: IntersectionObserver = new IntersectionObserver(
      (entries: IntersectionObserverEntry[]): void => {
        const visible: boolean = entries.some((entry: IntersectionObserverEntry): boolean => entry.isIntersecting);
        if (!visible || loading) {
          return;
        }
        if (loaded >= first.totalRecordCount) {
          observer.disconnect();
          return;
        }
        loading = true;
        const placeholders: HTMLLIElement[] = skeletonCards(12, "poster");
        list.append(...placeholders);
        api
          .libraryItems(libraryId, current, loaded)
          .then((page: ItemsPage): void => {
            list.append(...cards(context, page.items, "poster"));
            loaded += page.items.length;
            if (page.items.length === 0) {
              observer.disconnect();
            }
          })
          .catch((error: unknown): void => {
            observer.disconnect();
            context.notify(errorMessage(error));
          })
          .finally((): void => {
            placeholders.forEach((placeholder: HTMLLIElement): void => placeholder.remove());
            loading = false;
            // Still in view after a short page: observe again so loading continues.
            observer.unobserve(sentinel);
            if (loaded < first.totalRecordCount) {
              observer.observe(sentinel);
            }
          });
      },
      { rootMargin: "800px" },
    );
    observer.observe(sentinel);
    paging = observer;
  }
}

export async function listView(
  context: AppContext,
  title: string,
  load: () => Promise<MediaItem[]>,
  emptyDetail: string,
): Promise<HTMLElement> {
  const items: MediaItem[] = await load();
  const body: HTMLElement =
    items.length === 0 ? emptyState("No results", emptyDetail) : grid(context, items, "poster");
  return h(
    "div",
    "page",
    h("div", "page-head", h("h1", "", title), h("span", "count", String(items.length))),
    body,
  );
}

/** A two-state button that asks the server to flip a flag and shows the confirmed state. */
function toggle(
  context: AppContext,
  iconName: IconName,
  labels: readonly [off: string, on: string],
  initial: boolean,
  change: (next: boolean) => Promise<UserData>,
  read: (data: UserData) => boolean,
): HTMLButtonElement {
  let on: boolean = initial;
  const label: HTMLElement = h("span", "");
  const element: HTMLButtonElement = button("button large", (): void => {
    element.disabled = true;
    change(!on)
      .then((data: UserData): void => {
        on = read(data);
        draw();
        context.invalidate();
      })
      .catch((error: unknown): void => context.notify(errorMessage(error)))
      .finally((): void => {
        element.disabled = false;
      });
  }, icon(iconName), label);
  // A stable id lets the page refresh that follows put the focus back on this button.
  element.id = `toggle-${iconName}`;

  function draw(): void {
    element.setAttribute("aria-pressed", String(on));
    label.textContent = labels[on ? 1 : 0];
  }

  draw();
  return element;
}

/** What a collection, a playlist or an album contains; nothing for anything else. */
function loadContents(item: MediaItem): Promise<MediaItem[]> {
  switch (item.kind) {
    case "BoxSet":
    case "MusicAlbum":
      return api.children(item.id);
    case "Playlist":
      return api.playlistItems(item.id);
    default:
      return Promise.resolve([]);
  }
}

/** The entries of a playlist or an album; playing one goes on with those after it. */
function trackList(context: AppContext, tracks: readonly MediaItem[], queue: readonly string[]): HTMLElement {
  const rows: HTMLLIElement[] = tracks.map((track: MediaItem, index: number): HTMLLIElement => {
    const row: HTMLButtonElement = button(
      "episode",
      (): void => context.play(track.id, track.kind !== "Audio", { queue }),
      h("span", "episode-number", String(index + 1)),
      track.kind === "Audio" ? null : artwork(context, track, "wide", 220),
      h(
        "span",
        "episode-body",
        h("span", "episode-title", track.name),
        h("span", "episode-meta", formatRuntime(track.runTimeTicks) ?? ""),
      ),
    );
    row.title = `Play ${track.name}`;
    row.disabled = !isPlayable(track);
    return h("li", "", row);
  });
  return h("section", "row", h("ul", "episodes", ...rows));
}

function peopleRow(context: AppContext, people: readonly Person[]): HTMLElement | null {
  if (people.length === 0) {
    return null;
  }
  const cells: HTMLLIElement[] = people.slice(0, MAX_PEOPLE).map((person: Person): HTMLLIElement => {
    const url: string | null = personImageUrl(
      context.session.serverUrl,
      person,
      imageWidth(PORTRAIT_WIDTH, window.devicePixelRatio),
    );
    const card: HTMLButtonElement = button(
      "person",
      (): void => context.navigate({ name: "person", id: person.id, title: person.name }),
      h(
        "span",
        "person-photo",
        h("span", "artwork-letter", person.name.slice(0, 1)),
        url === null ? null : fadeImage(url, ""),
      ),
      h("span", "card-title", person.name),
      h("span", "card-subtitle", person.role ?? person.kind ?? ""),
    );
    card.title = person.name;
    return h("li", "", card);
  });
  return h("section", "row", h("div", "row-head", h("h2", "", "Cast and crew")), h("ul", "scroller people", ...cells));
}

/** Plays the trailer kept on the server when there is one, else opens the one on the web. */
function playTrailer(context: AppContext, item: MediaItem): void {
  const fail = (error: unknown): void => context.notify(errorMessage(error));
  const remote: string | undefined = item.remoteTrailers[0]?.url;
  const openRemote = (): void => {
    if (remote === undefined) {
      context.notify("This trailer is not available.", "info");
    } else {
      api.openUrl(remote).catch(fail);
    }
  };
  if ((item.localTrailerCount ?? 0) === 0) {
    openRemote();
    return;
  }
  api
    .localTrailers(item.id)
    .then((trailers: MediaItem[]): void => {
      const first: MediaItem | undefined = trailers[0];
      if (first === undefined) {
        openRemote();
      } else {
        context.play(first.id, false);
      }
    })
    .catch(fail);
}

/** Marks one episode watched or not, without opening it. */
function watchedButton(context: AppContext, episode: MediaItem): HTMLButtonElement {
  const watched: boolean = episode.userData.played;
  const element: HTMLButtonElement = iconButton(
    "check",
    watched ? `Mark ${episode.name} unwatched` : `Mark ${episode.name} watched`,
    (): void => {
      element.disabled = true;
      api
        .setPlayed(episode.id, !watched)
        // The refresh redraws the row with the server's answer.
        .then((): void => context.invalidate())
        .catch((error: unknown): void => {
          element.disabled = false;
          context.notify(errorMessage(error));
        });
    },
  );
  element.setAttribute("aria-pressed", String(watched));
  return element;
}

function episodeRow(context: AppContext, episode: MediaItem, index: number): HTMLLIElement {
  const row: HTMLButtonElement = button(
    "episode",
    (): void => context.play(episode.id, true),
    h("span", "episode-number", episode.indexNumber === null ? "–" : String(episode.indexNumber)),
    artwork(context, episode, "wide", 220),
    h(
      "span",
      "episode-body",
      h("span", "episode-title", episode.name),
      h("span", "episode-meta", formatRuntime(episode.runTimeTicks) ?? ""),
      h("span", "episode-overview", episode.overview ?? ""),
    ),
  );
  row.title = `Play ${episode.name}`;
  const details: HTMLButtonElement = iconButton("info", `Details of ${episode.name}`, (): void =>
    context.navigate({ name: "item", id: episode.id }),
  );
  const actions: HTMLElement = h("span", "episode-actions", watchedButton(context, episode), details);
  const cell: HTMLLIElement = h("li", "rise episode-cell", row, actions);
  cell.style.setProperty("--i", String(Math.min(index, 14)));
  return cell;
}

/** A show's seasons, fetched once for both its Play button and its season tabs. */
interface Show {
  readonly series: MediaItem;
  readonly seasons: readonly MediaItem[];
}

/** The episode a show's Play button starts: the next one up, else the very first. */
async function seriesStart(show: Show, next: MediaItem | undefined): Promise<MediaItem | null> {
  if (next !== undefined) {
    return next;
  }
  const first: MediaItem | undefined = firstRegularSeason(show.seasons);
  return first === undefined ? null : ((await api.episodes(show.series.id, first.id))[0] ?? null);
}

/** The season tab last opened per show, kept while the app runs: watching or marking rebuilds the page. */
const openedSeasons: Map<string, string> = new Map<string, string>();

function seasonsBlock(context: AppContext, show: Show, seasonId: string | null): HTMLElement {
  const { series, seasons }: Show = show;
  const opened: number = seasonIndex(seasons, seasonId);
  const tabs: HTMLElement = h("div", "tabs");
  tabs.setAttribute("role", "tablist");
  arrowNavigation(tabs);
  const list: HTMLUListElement = h("ul", "episodes");
  let request: number = 0;

  function select(season: MediaItem, tab: HTMLButtonElement): void {
    for (const other of tabs.children) {
      other.setAttribute("aria-selected", String(other === tab));
      // Tab reaches the selected season only; the arrow keys move between seasons.
      other.setAttribute("tabindex", other === tab ? "0" : "-1");
    }
    openedSeasons.set(series.id, season.id);
    const current: number = ++request;
    list.replaceChildren(
      ...Array.from({ length: 4 }, (): HTMLLIElement => h("li", "episode-skeleton skeleton")),
    );
    api
      .episodes(series.id, season.id)
      .then((episodes: MediaItem[]): void => {
        // A slower answer for a tab the user already left must not overwrite the list.
        if (current === request) {
          list.replaceChildren(
            ...episodes.map((episode: MediaItem, index: number): HTMLLIElement => episodeRow(context, episode, index)),
          );
        }
      })
      .catch((error: unknown): void => context.notify(errorMessage(error)));
  }

  seasons.forEach((season: MediaItem, index: number): void => {
    const tab: HTMLButtonElement = button("tab", (): void => select(season, tab), season.name);
    tab.setAttribute("role", "tab");
    tabs.append(tab);
    if (index === opened) {
      select(season, tab);
    }
  });
  return seasons.length === 0
    ? emptyState("No episodes", "This show has no seasons yet.")
    : h("section", "seasons", tabs, list);
}

export async function itemView(context: AppContext, itemId: string, seasonId: string | null): Promise<HTMLElement> {
  const [item, similar]: [MediaItem, MediaItem[]] = await Promise.all([
    api.item(itemId),
    // A page without suggestions is still a page.
    api.similar(itemId).catch((): MediaItem[] => []),
  ]);
  const actions: HTMLElement = h("div", "actions");
  const isSeries: boolean = item.kind === "Series";
  // A show without a Play button is still a page: say why, and show the rest.
  const missingStart: (error: unknown) => null = (error: unknown): null => {
    context.notify(errorMessage(error));
    return null;
  };
  const [contents, seasons, nextUp]: [MediaItem[], MediaItem[], MediaItem[] | null] = await Promise.all([
    loadContents(item),
    isSeries ? api.seasons(item.id) : Promise.resolve([]),
    isSeries ? api.seriesNextUp(item.id).catch(missingStart) : Promise.resolve([]),
  ]);
  const show: Show = { series: item, seasons };
  const start: MediaItem | null =
    isSeries && nextUp !== null ? await seriesStart(show, nextUp[0]).catch(missingStart) : null;
  const queue: string[] = contents.filter(isPlayable).map((entry: MediaItem): string => entry.id);
  // Which file plays, for an item that exists in several versions.
  let sourceId: string | undefined = undefined;
  const versions: HTMLSelectElement | null = item.mediaSources.length > 1 ? h("select", "input select") : null;
  if (versions !== null) {
    versions.setAttribute("aria-label", "Version");
    versions.append(...item.mediaSources.map((source): HTMLOptionElement => h("option", "", source.name)));
    versions.addEventListener("change", (): void => {
      sourceId = item.mediaSources[versions.selectedIndex]?.id;
    });
  }
  if (isPlayable(item)) {
    actions.append(
      button(
        "button primary large",
        (): void => context.play(item.id, true, { sourceId }),
        icon("play"),
        playLabel(item),
      ),
    );
    if (canResume(item)) {
      actions.append(
        button("button large", (): void => context.play(item.id, false, { sourceId }), icon("rewind"), "Start over"),
      );
    }
  } else if (start !== null) {
    const play: HTMLButtonElement = button(
      "button primary large",
      (): void => context.play(start.id, true),
      icon("play"),
      playLabel(start),
    );
    play.title = `Play ${start.name}`;
    actions.append(play);
  } else if (queue.length > 0) {
    actions.append(
      button("button primary large", (): void => playQueue(context, queue), icon("play"), "Play all"),
    );
  }
  if (item.kind === "Series" || item.kind === "BoxSet") {
    actions.append(button("button large", (): void => shuffle(context, item.id), icon("shuffle"), "Shuffle"));
  } else if (queue.length > 1) {
    // shortcut: sort-by-random is slightly biased, fine for a playlist; use Fisher-Yates if it ever matters.
    const mixed = (): string[] => [...queue].sort((): number => Math.random() - 0.5);
    actions.append(button("button large", (): void => playQueue(context, mixed()), icon("shuffle"), "Shuffle"));
  }
  if ((item.localTrailerCount ?? 0) > 0 || item.remoteTrailers.length > 0) {
    actions.append(button("button large", (): void => playTrailer(context, item), icon("film"), "Trailer"));
  }
  actions.append(
    toggle(
      context,
      "heart",
      ["Favorite", "Favorited"],
      item.userData.isFavorite,
      (next: boolean): Promise<UserData> => api.setFavorite(item.id, next),
      (data: UserData): boolean => data.isFavorite,
    ),
    toggle(
      context,
      "check",
      ["Mark watched", "Watched"],
      item.userData.played,
      (next: boolean): Promise<UserData> => api.setPlayed(item.id, next),
      (data: UserData): boolean => data.played,
    ),
  );

  const detail: HTMLElement = h("div", "detail");
  const backdrop: string | null = backdropUrl(context, item);
  if (backdrop !== null) {
    detail.append(h("div", "detail-backdrop", fadeImage(backdrop, "")));
  }
  const parent: Route | null =
    item.kind === "Episode" && item.seriesId !== null ? { name: "item", id: item.seriesId } : null;
  const tagline: string | undefined = item.taglines[0];
  const meta: string = metaLine(item);
  detail.append(
    h(
      "div",
      "detail-content",
      artwork(context, item, item.kind === "Episode" ? "wide" : "poster", 300),
      h(
        "div",
        "detail-text",
        parent === null
          ? null
          : button("link eyebrow", (): void => context.navigate(parent), item.seriesName ?? "Show"),
        h("h1", "detail-title", item.name),
        meta === "" ? null : h("p", "detail-meta", meta),
        item.genres.length === 0
          ? null
          : h("ul", "chips", ...item.genres.map((genre: string): HTMLLIElement => h("li", "chip", genre))),
        actions,
        versions,
        tagline === undefined ? null : h("p", "tagline", tagline),
        h("p", "overview", item.overview ?? ""),
      ),
    ),
  );
  const page: HTMLElement = h("div", "page", detail);
  if (item.kind === "Series") {
    page.append(seasonsBlock(context, show, seasonId ?? openedSeasons.get(item.id) ?? start?.seasonId ?? null));
  }
  if (contents.length > 0) {
    page.append(
      item.kind === "BoxSet"
        ? h("section", "row", grid(context, contents, "poster"))
        : trackList(context, contents, queue),
    );
  }
  const cast: HTMLElement | null = peopleRow(context, item.people);
  if (cast !== null) {
    page.append(cast);
  }
  if (item.kind === "Movie" || item.kind === "Series") {
    const more: HTMLElement | null = row(context, "More like this", similar, "poster");
    if (more !== null) {
      page.append(more);
    }
  }
  return page;
}

export function buildView(context: AppContext, route: Route): Promise<HTMLElement> {
  switch (route.name) {
    case "home":
      return homeView(context);
    case "stats":
      return statsView(context);
    case "favorites":
      return listView(context, "Favorites", api.favorites, "Mark something as favorite to find it here.");
    case "library":
      return libraryView(context, route.id, route.title);
    case "item":
      return itemView(context, route.id, route.seasonId ?? null);
    case "person":
      return listView(
        context,
        route.title,
        (): Promise<MediaItem[]> => api.personItems(route.id),
        "Nothing in your libraries with this person.",
      );
    case "settings":
      return settingsView(context);
    case "search":
      return listView(
        context,
        `Results for “${route.term}”`,
        (): Promise<MediaItem[]> => api.search(route.term),
        "Try another title.",
      );
  }
}

/** What a page shows while its data loads: the shape of the page, without content. */
export function skeletonView(route: Route): HTMLElement {
  function strip(shape: CardShape, count: number): HTMLElement {
    return h(
      "section",
      "row",
      h("div", "row-head", h("span", "skeleton skeleton-heading")),
      h("ul", `scroller ${shape}`, ...skeletonCards(count, shape)),
    );
  }
  switch (route.name) {
    case "home":
      return h("div", "page home", h("div", "spotlight skeleton"), strip("wide", 5), strip("poster", 9));
    case "item":
      return h(
        "div",
        "page",
        h(
          "div",
          "detail",
          h(
            "div",
            "detail-content",
            h("span", "artwork poster skeleton"),
            h(
              "div",
              "detail-text",
              h("span", "skeleton skeleton-title"),
              h("span", "skeleton skeleton-line short"),
              h("span", "skeleton skeleton-block"),
            ),
          ),
        ),
      );
    case "stats":
      return h(
        "div",
        "page stats",
        h(
          "section",
          "stats-hero",
          h("span", "skeleton skeleton-heading"),
          h("span", "skeleton stats-total-skeleton"),
          h("span", "skeleton skeleton-line short"),
        ),
        h("span", "skeleton skeleton-block"),
      );
    case "favorites":
    case "library":
    case "search":
    case "person":
    case "settings":
      return h(
        "div",
        "page",
        h("div", "page-head", h("span", "skeleton skeleton-title")),
        h("ul", "grid poster", ...skeletonCards(24, "poster")),
      );
  }
}
