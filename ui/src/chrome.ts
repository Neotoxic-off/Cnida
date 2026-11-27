// Window chrome drawn by the app itself: the window has no native title bar.

import * as api from "./api.ts";
import { h, iconButton } from "./dom.ts";
import type { WindowAction } from "./types.ts";

/** Whether the app runs on a phone or tablet: main.ts sets it at startup. */
export function isMobile(): boolean {
  return document.documentElement.dataset["mobile"] !== undefined;
}

/** Lets the user move the window by dragging `element` (and maximize it by double-click). */
export function draggable<T extends HTMLElement>(element: T): T {
  // A phone app fills the screen: there is no window to move.
  if (!isMobile()) {
    element.setAttribute("data-tauri-drag-region", "");
  }
  return element;
}

/** Minimize, maximize and close buttons. */
export function windowControls(): HTMLElement {
  function act(action: WindowAction): void {
    // Nothing useful can be shown if the window itself refuses: the button simply does nothing.
    api.windowAction(action).catch((): void => undefined);
  }
  const close: HTMLButtonElement = iconButton("close", "Close", (): void => act("close"));
  close.classList.add("window-close");
  return h(
    "div",
    "window-controls",
    iconButton("minimize", "Minimize", (): void => act("minimize")),
    iconButton("maximize", "Maximize", (): void => act("toggleMaximize")),
    close,
  );
}
