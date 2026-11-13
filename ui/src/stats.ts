// Watch statistics: the counter on the home page and the dedicated Stats page.

import * as api from "./api.ts";
import { emptyState, row } from "./cards.ts";
import { button, h, icon } from "./dom.ts";
import { formatCount, formatDays, sharePercent, ticksToHours } from "./format.ts";
import type { AppContext, GenreStat, WatchStats } from "./types.ts";

const COUNT_UP_MS: number = 1400;

let pending: Promise<WatchStats> | null = null;

/** The statistics, asked from the server once and then shared until `forgetStats`. */
function loadStats(): Promise<WatchStats> {
  if (pending === null) {
    const request: Promise<WatchStats> = api.watchStats();
    pending = request;
    // A failed request must not be remembered: the next visit tries again.
    request.catch((): void => {
      if (pending === request) {
        pending = null;
      }
    });
  }
  return pending;
}

/** Call when what the user has watched may have changed. */
export function forgetStats(): void {
  pending = null;
}

/** Counts up to `target`. The final value is written first, so it shows even without frames. */
function countUp(element: HTMLElement, target: number, suffix: string): void {
  element.textContent = `${formatCount(target)}${suffix}`;
  if (target <= 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const started: number = performance.now();
  function frame(now: number): void {
    const progress: number = Math.min(1, (now - started) / COUNT_UP_MS);
    const eased: number = 1 - Math.pow(1 - progress, 4);
    element.textContent = `${formatCount(Math.round(target * eased))}${suffix}`;
    if (progress < 1) {
      requestAnimationFrame(frame);
    }
  }
  requestAnimationFrame(frame);
}

function titlesLine(stats: WatchStats): string {
  return `${formatCount(stats.movieCount)} movies  ·  ${formatCount(stats.episodeCount)} episodes`;
}

/** The home page counter. It loads on its own so that it never delays the page. */
export function statLine(context: AppContext): HTMLElement {
  const hours: HTMLElement = h("span", "statline-hours skeleton");
  const detail: HTMLElement = h("span", "statline-detail");
  const line: HTMLButtonElement = button(
    "statline",
    (): void => context.navigate({ name: "stats" }),
    hours,
    h("span", "statline-label", "watched"),
    detail,
    h("span", "spacer"),
    h("span", "statline-more", "View stats", icon("next")),
  );
  loadStats()
    .then((stats: WatchStats): void => {
      hours.classList.remove("skeleton");
      countUp(hours, ticksToHours(stats.totalTicks), "h");
      detail.textContent = titlesLine(stats);
    })
    // The counter is a bonus: if it cannot load, the home page simply goes without it.
    .catch((): void => line.remove());
  return line;
}

function tile(label: string, value: string, detail: string): HTMLElement {
  return h(
    "div",
    "tile rise",
    h("span", "eyebrow", label),
    h("span", "tile-value", value),
    h("span", "muted", detail),
  );
}

function genreBar(genre: GenreStat, largest: number, index: number): HTMLLIElement {
  const fill: HTMLElement = h("span", "bar-fill");
  fill.style.setProperty("--w", `${sharePercent(genre.ticks, largest)}%`);
  const item: HTMLLIElement = h(
    "li",
    "bar rise",
    h("span", "bar-name", genre.name),
    h("span", "bar-track", fill),
    h("span", "bar-value", `${formatCount(ticksToHours(genre.ticks))}h`),
    h("span", "bar-count", `${formatCount(genre.count)} titles`),
  );
  item.style.setProperty("--i", String(index));
  return item;
}

export async function statsView(context: AppContext): Promise<HTMLElement> {
  const stats: WatchStats = await loadStats();
  if (stats.movieCount + stats.episodeCount === 0) {
    return h(
      "div",
      "page",
      h("div", "page-head", h("h1", "", "Stats")),
      emptyState("Nothing watched yet", "Finish a movie or an episode and your watch time shows up here."),
    );
  }
  const total: HTMLElement = h("span", "stats-total");
  countUp(total, ticksToHours(stats.totalTicks), "h");
  const largest: number = stats.genres[0]?.ticks ?? 0;
  const titles: number = stats.movieCount + stats.episodeCount;
  return h(
    "div",
    "page stats",
    h(
      "section",
      "stats-hero",
      h("span", "eyebrow", "Your watch time"),
      h("h1", "stats-headline", total, h("span", "stats-word", "watched")),
      h("p", "stats-sub", `${formatDays(stats.totalTicks)} of screen time across ${formatCount(titles)} titles.`),
    ),
    h(
      "section",
      "tiles",
      tile("Movies", `${formatCount(ticksToHours(stats.movieTicks))}h`, `${formatCount(stats.movieCount)} watched`),
      tile("Episodes", `${formatCount(ticksToHours(stats.episodeTicks))}h`, `${formatCount(stats.episodeCount)} watched`),
      tile("In days", formatDays(stats.totalTicks).replace(" days", ""), "of continuous playback"),
    ),
    stats.genres.length === 0
      ? null
      : h(
          "section",
          "row",
          h("div", "row-head", h("h2", "", "Top genres"), h("span", "count", String(stats.genres.length))),
          h(
            "ul",
            "bars",
            ...stats.genres.map((genre: GenreStat, index: number): HTMLLIElement => genreBar(genre, largest, index)),
          ),
        ),
    row(context, "Longest movies you watched", stats.longest, "poster"),
  );
}
