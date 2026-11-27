// Small typed DOM helpers. Text always goes through text nodes, never through HTML parsing.

import { arrowTarget } from "./format.ts";

export type Child = Node | string | null;

export type IconName =
  | "play"
  | "pause"
  | "back"
  | "heart"
  | "check"
  | "search"
  | "volume"
  | "mute"
  | "fullscreen"
  | "exitFullscreen"
  | "logout"
  | "rewind"
  | "forward"
  | "previous"
  | "next"
  | "captions"
  | "audio"
  | "info"
  | "alert"
  | "home"
  | "chart"
  | "film"
  | "arrowRight"
  | "minimize"
  | "maximize"
  | "close"
  | "speed"
  | "skipBack"
  | "skipForward"
  | "list"
  | "shuffle";

const SVG_NAMESPACE: string = "http://www.w3.org/2000/svg";

const ICON_PATHS: Readonly<Record<IconName, string>> = {
  play: "M6 4l14 8-14 8z",
  pause: "M7 4v16M17 4v16",
  back: "M19 12H5M12 19l-7-7 7-7",
  heart:
    "M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z",
  check: "M20 6L9 17l-5-5",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35",
  volume: "M11 5L6 9H2v6h4l5 4V5zM15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14",
  mute: "M11 5L6 9H2v6h4l5 4V5zM23 9l-6 6M17 9l6 6",
  fullscreen:
    "M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3",
  exitFullscreen:
    "M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  rewind: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5",
  forward: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5",
  previous: "M15 18l-6-6 6-6",
  next: "M9 18l6-6-6-6",
  captions:
    "M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM7 15h4M15 15h2M7 11h2M13 11h4",
  audio: "M2 10v3M6 6v11M10 3v18M14 8v7M18 5v13M22 10v3",
  info: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01",
  alert: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 8v4M12 16h.01",
  home: "M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  chart: "M5 20V11M12 20V4M19 20v-6",
  film: "M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4",
  arrowRight: "M5 12h14M12 5l7 7-7 7",
  minimize: "M5 12h14",
  maximize: "M6 6h12v12H6z",
  close: "M6 6l12 12M18 6L6 18",
  speed: "M12 14l4-4M5.2 18a9 9 0 1 1 13.6 0",
  skipBack: "M19 20L9 12l10-8v16zM5 19V5",
  skipForward: "M5 4l10 8-10 8V4zM19 5v14",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  shuffle: "M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5",
};

/** Creates an element with a class and children. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: readonly Child[]
): HTMLElementTagNameMap[K] {
  const element: HTMLElementTagNameMap[K] = document.createElement(tag);
  if (className !== "") {
    element.className = className;
  }
  element.append(...children.filter((child: Child): child is Node | string => child !== null));
  return element;
}

/** A decorative icon; the surrounding control carries the accessible name. */
export function icon(name: IconName): SVGElement {
  const svg: SVGElement = document.createElementNS(SVG_NAMESPACE, "svg") as SVGElement;
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", `icon icon-${name}`);
  const path: SVGElement = document.createElementNS(SVG_NAMESPACE, "path") as SVGElement;
  path.setAttribute("d", ICON_PATHS[name]);
  svg.append(path);
  return svg;
}

export function setIcon(button: HTMLButtonElement, name: IconName, label: string): void {
  button.replaceChildren(icon(name));
  button.setAttribute("aria-label", label);
  button.title = label;
}

export function button(
  className: string,
  onClick: () => void,
  ...children: readonly Child[]
): HTMLButtonElement {
  const element: HTMLButtonElement = h("button", className, ...children);
  element.type = "button";
  element.addEventListener("click", onClick);
  return element;
}

export function iconButton(name: IconName, label: string, onClick: () => void): HTMLButtonElement {
  const element: HTMLButtonElement = button("icon-button", onClick);
  setIcon(element, name, label);
  return element;
}

/** Arrow keys, Home and End move the focus between the enabled buttons of `container`. */
export function arrowNavigation(container: HTMLElement): void {
  container.addEventListener("keydown", (event: KeyboardEvent): void => {
    const items: HTMLButtonElement[] = [...container.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const focused: Element | null = document.activeElement;
    const index: number = items.findIndex((item: HTMLButtonElement): boolean => item === focused);
    const target: number | null = arrowTarget(event.key, index, items.length);
    if (target !== null) {
      event.preventDefault();
      items[target]?.focus();
    }
  });
}
