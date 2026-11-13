// Window chrome drawn by the app itself: the window has no native title bar.

import * as api from "./api.ts";
import { h, iconButton } from "./dom.ts";
import type { WindowAction } from "./types.ts";

/** Lets the user move the window by dragging `element` (and maximize it by double-click). */
export function draggable<T extends HTMLElement>(element: T): T {
  element.setAttribute("data-tauri-drag-region", "");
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
