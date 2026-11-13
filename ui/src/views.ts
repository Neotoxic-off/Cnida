// The pages of the app. Each builds its DOM from data fetched through the typed API.

import * as api from "./api.ts";
import { artwork, cards, emptyState, fadeImage, grid, row, skeletonCards } from "./cards.ts";
import { button, h, icon, type IconName } from "./dom.ts";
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
  pickSpotlight,
  ticksToSeconds,
} from "./format.ts";
import { statLine, statsView } from "./stats.ts";
import type { AppContext, CardShape, ItemsPage, MediaItem, Route, Spotlight, UserData } from "./types.ts";

const BACKDROP_WIDTH: number = 1280;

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
    statLine(context),
    row(context, "My Media", libraries.filter(isShownLibrary), "wide"),
    row(context, "Continue watching", resume, "wide"),
    row(context, "Next up", next, "wide"),
    row(context, "Recently added", recent, "poster"),
  );
  if (page.childElementCount === 0) {
    page.append(emptyState("Nothing here yet", "This server has no video library you can access."));
  }
  return page;
}

export async function libraryView(
  context: AppContext,
  libraryId: string,
  title: string,
): Promise<HTMLElement> {
  const first: ItemsPage = await api.libraryItems(libraryId, 0);
  if (first.items.length === 0) {
    return h(
      "div",
      "page",
      h("div", "page-head", h("h1", "", title)),
      emptyState("Empty library", "No movies or shows were found here."),
    );
  }
  const list: HTMLUListElement = grid(context, first.items, "poster");
  const sentinel: HTMLElement = h("div", "sentinel");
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
        .libraryItems(libraryId, loaded)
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

  return h(
    "div",
    "page",
    h("div", "page-head", h("h1", "", title), h("span", "count", String(first.totalRecordCount))),
    list,
    sentinel,
  );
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

  function draw(): void {
    element.setAttribute("aria-pressed", String(on));
    label.textContent = labels[on ? 1 : 0];
  }

  draw();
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
  const cell: HTMLLIElement = h("li", "rise", row);
  cell.style.setProperty("--i", String(Math.min(index, 14)));
  return cell;
}

async function seasonsBlock(context: AppContext, series: MediaItem): Promise<HTMLElement> {
  const seasons: MediaItem[] = await api.seasons(series.id);
  const tabs: HTMLElement = h("div", "tabs");
  tabs.setAttribute("role", "tablist");
  const list: HTMLUListElement = h("ul", "episodes");
  let request: number = 0;

  function select(season: MediaItem, tab: HTMLButtonElement): void {
    for (const other of tabs.children) {
      other.setAttribute("aria-selected", String(other === tab));
    }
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
    if (index === 0) {
      select(season, tab);
    }
  });
  return seasons.length === 0
    ? emptyState("No episodes", "This show has no seasons yet.")
    : h("section", "seasons", tabs, list);
}

export async function itemView(context: AppContext, itemId: string): Promise<HTMLElement> {
  const item: MediaItem = await api.item(itemId);
  const actions: HTMLElement = h("div", "actions");
  if (isPlayable(item)) {
    actions.append(
      button("button primary large", (): void => context.play(item.id, true), icon("play"), playLabel(item)),
    );
    if (canResume(item)) {
      actions.append(
        button("button large", (): void => context.play(item.id, false), icon("rewind"), "Start over"),
      );
    }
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
        tagline === undefined ? null : h("p", "tagline", tagline),
        h("p", "overview", item.overview ?? ""),
      ),
    ),
  );
  const page: HTMLElement = h("div", "page", detail);
  if (item.kind === "Series") {
    page.append(await seasonsBlock(context, item));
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
      return itemView(context, route.id);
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
      return h(
        "div",
        "page",
        h("div", "page-head", h("span", "skeleton skeleton-title")),
        h("ul", "grid poster", ...skeletonCards(24, "poster")),
      );
  }
}
