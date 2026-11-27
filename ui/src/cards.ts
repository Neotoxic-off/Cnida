// Cards, grids, rows and skeletons shared by every view.

import { h, icon, iconButton } from "./dom.ts";
import { cardLabel, cardSubtitle, cardTitle, imageUrl, imageWidth, isPlayable, progressPercent } from "./format.ts";
import type { AppContext, CardShape, MediaItem, Route } from "./types.ts";

const LAYOUT_WIDTH: Readonly<Record<CardShape, number>> = { poster: 220, wide: 360 };
/** Cards rise in one after the other; past this many the delay stops growing. */
const MAX_STAGGER: number = 14;

function routeOf(item: MediaItem): Route {
  if (item.kind === "CollectionFolder") {
    return { name: "library", id: item.id, title: item.name };
  }
  // A season has no page of its own: its show lists it, opened on that season.
  if (item.kind === "Season" && item.seriesId !== null) {
    return { name: "item", id: item.seriesId, seasonId: item.id };
  }
  return { name: "item", id: item.id };
}

/** An image that fades in once decoded, and removes itself if it cannot load. */
export function fadeImage(url: string, className: string): HTMLImageElement {
  const image: HTMLImageElement = h("img", className);
  image.alt = "";
  image.decoding = "async";
  image.loading = "lazy";
  image.addEventListener("load", (): void => image.classList.add("loaded"));
  image.addEventListener("error", (): void => image.remove());
  image.src = url;
  return image;
}

/** The picture of an item with its watch state drawn over it. */
export function artwork(
  context: AppContext,
  item: MediaItem,
  shape: CardShape,
  layoutWidth: number = LAYOUT_WIDTH[shape],
): HTMLElement {
  // Music comes with square covers.
  const square: boolean = item.kind === "MusicAlbum" || item.kind === "Audio" || item.kind === "Playlist";
  const frame: HTMLElement = h(
    "span",
    `artwork ${shape}${square ? " square" : ""}`,
    h("span", "artwork-letter", item.name.slice(0, 1)),
  );
  // The letter and the progress bar are pictures of the title and the watch state: the label
  // of the card or row says both in words.
  frame.setAttribute("aria-hidden", "true");
  const width: number = imageWidth(layoutWidth, window.devicePixelRatio);
  const url: string | null = imageUrl(context.session.serverUrl, item, shape, width);
  if (url !== null) {
    frame.append(fadeImage(url, ""));
  }
  if (isPlayable(item)) {
    frame.append(h("span", "artwork-play", icon("play")));
  }
  const percent: number = progressPercent(item);
  if (item.userData.played) {
    const badge: HTMLElement = h("span", "badge", icon("check"));
    badge.title = "Watched";
    frame.append(badge);
  } else if (percent > 0) {
    const progress: HTMLProgressElement = h("progress", "");
    progress.max = 100;
    progress.value = percent;
    frame.append(progress);
  }
  return frame;
}

export function itemCard(
  context: AppContext,
  item: MediaItem,
  shape: CardShape,
  index: number,
): HTMLLIElement {
  const card: HTMLButtonElement = h(
    "button",
    "card",
    artwork(context, item, shape),
    h("span", "card-title", cardTitle(item)),
    h("span", "card-subtitle", cardSubtitle(item)),
  );
  card.type = "button";
  card.title = cardTitle(item);
  card.setAttribute("aria-label", cardLabel(item));
  // The play badge on the artwork plays; the rest of the card opens the item's page.
  card.addEventListener("click", (event: MouseEvent): void => {
    const onPlay: boolean = event.target instanceof Element && event.target.closest(".artwork-play") !== null;
    if (onPlay) {
      context.play(item.id, true);
    } else {
      context.navigate(routeOf(item));
    }
  });
  const cell: HTMLLIElement = h("li", "rise", card);
  cell.style.setProperty("--i", String(Math.min(index, MAX_STAGGER)));
  return cell;
}

export function cards(
  context: AppContext,
  items: readonly MediaItem[],
  shape: CardShape,
): HTMLLIElement[] {
  return items.map((item: MediaItem, index: number): HTMLLIElement => itemCard(context, item, shape, index));
}

export function grid(
  context: AppContext,
  items: readonly MediaItem[],
  shape: CardShape,
): HTMLUListElement {
  return h("ul", `grid ${shape}`, ...cards(context, items, shape));
}

/** A titled, horizontally scrolling strip of cards; `null` when there is nothing to show. */
export function row(
  context: AppContext,
  title: string,
  items: readonly MediaItem[],
  shape: CardShape,
): HTMLElement | null {
  if (items.length === 0) {
    return null;
  }
  const scroller: HTMLUListElement = h("ul", `scroller ${shape}`, ...cards(context, items, shape));
  function page(direction: -1 | 1): void {
    scroller.scrollBy({ left: direction * scroller.clientWidth * 0.85, behavior: "smooth" });
  }
  const previous: HTMLButtonElement = iconButton("previous", `Scroll ${title} back`, (): void => page(-1));
  const next: HTMLButtonElement = iconButton("next", `Scroll ${title} forward`, (): void => page(1));

  function refresh(): void {
    const end: number = scroller.scrollWidth - scroller.clientWidth;
    previous.disabled = scroller.scrollLeft <= 1;
    next.disabled = scroller.scrollLeft >= end - 1;
    // No arrows at all when everything fits.
    previous.hidden = next.hidden = end <= 1;
  }

  scroller.addEventListener("scroll", refresh, { passive: true });
  new ResizeObserver(refresh).observe(scroller);
  return h(
    "section",
    "row",
    h("div", "row-head", h("h2", "", title), h("span", "count", String(items.length)), h("span", "spacer"), previous, next),
    scroller,
  );
}

export function skeletonCards(count: number, shape: CardShape): HTMLLIElement[] {
  return Array.from({ length: count }, (): HTMLLIElement =>
    h(
      "li",
      "skeleton-card",
      h("span", `artwork ${shape} skeleton`),
      h("span", "skeleton skeleton-line"),
      h("span", "skeleton skeleton-line short"),
    ),
  );
}

export function emptyState(title: string, detail: string): HTMLElement {
  return h("div", "empty", h("p", "empty-title", title), h("p", "muted", detail));
}
