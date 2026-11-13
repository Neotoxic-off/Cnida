// Application shell: header bar, navigation with an instant-back cache, player wiring.

import * as api from "./api.ts";
import { draggable, windowControls } from "./chrome.ts";
import { button, h, icon, iconButton } from "./dom.ts";
import { errorMessage, routeKey } from "./format.ts";
import { loginView } from "./login.ts";
import { createPlayer, type PlayerView } from "./player.ts";
import { loadPrefs } from "./prefs.ts";
import { forgetStats } from "./stats.ts";
import type { AppContext, NowPlaying, PlaybackClosed, PlayOptions, Route, SessionInfo } from "./types.ts";
import { buildView, skeletonView } from "./views.ts";

const TOAST_MS: number = 6000;
const HOME: Route = { name: "home" };
const MOUSE_BACK_BUTTON: number = 3;
const MOUSE_FORWARD_BUTTON: number = 4;

/** A page kept in memory so that going back is instant and lands where the user was. */
interface CachedView {
  readonly element: HTMLElement;
  scrollY: number;
}

/** A tab of the header and the page it opens. */
interface Tab {
  readonly route: Route;
  readonly element: HTMLButtonElement;
}

/**
 * What a session adds around the pages: tabs, search and the user in the header, and the
 * place where pages are shown. Built once per session and then only updated, so nothing
 * around the page flashes when navigating.
 */
interface Shell {
  /** Where pages are shown. */
  readonly main: HTMLElement;
  readonly search: HTMLInputElement;
  /** Marks the current page in the header. */
  update(route: Route): void;
}

function byId(id: string): HTMLElement {
  const element: HTMLElement | null = document.getElementById(id);
  if (element === null) {
    throw new Error(`Missing element #${id}`);
  }
  return element;
}

const root: HTMLElement = byId("app");
const toast: HTMLElement = byId("toast");
const toastText: HTMLElement = h("span", "");
const cache: Map<string, CachedView> = new Map<string, CachedView>();

let session: SessionInfo | null = null;
let shell: Shell | null = null;
let stack: Route[] = [HOME];
let forwardStack: Route[] = [];
let renderToken: number = 0;
let toastTimer: number = 0;
/** The sign-in page is shown to add an account while another one is still in use. */
let addingAccount: boolean = false;

toast.append(icon("alert"), toastText);

function notify(message: string): void {
  toastText.textContent = message;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout((): void => {
    toast.hidden = true;
  }, TOAST_MS);
}

function currentRoute(): Route {
  return stack[stack.length - 1] ?? HOME;
}

/** Forgets everything that depends on what the user has watched. */
function forgetWatchState(): void {
  cache.clear();
  forgetStats();
}

/** Before leaving a page: remember its scroll position, and that it was already revealed. */
function leavePage(): void {
  const cached: CachedView | undefined = cache.get(routeKey(currentRoute()));
  if (cached !== undefined) {
    cached.scrollY = shell?.main.scrollTop ?? 0;
    // Coming back must show the page as it was, not replay its entrance.
    cached.element.classList.add("seen");
  }
}

const player: PlayerView = createPlayer(
  byId("player"),
  (closed: PlaybackClosed): void => {
    if (closed.error !== null) {
      notify(closed.error);
    }
    forgetWatchState();
    void render();
  },
  notify,
  (itemId: string, queue: readonly string[]): void => play(itemId, false, { queue }),
);

function navigate(route: Route): void {
  if (routeKey(route) === routeKey(currentRoute())) {
    return;
  }
  leavePage();
  forwardStack = [];
  if (route.name === "home") {
    stack = [HOME];
  } else if (route.name === "favorites" || route.name === "stats" || route.name === "search" || route.name === "settings") {
    stack = [HOME, route];
  } else {
    stack.push(route);
  }
  void render();
}

function back(): void {
  if (session !== null && stack.length > 1) {
    leavePage();
    const left: Route | undefined = stack.pop();
    if (left !== undefined) {
      forwardStack.push(left);
    }
    void render();
  }
}

function forward(): void {
  const next: Route | undefined = session === null ? undefined : forwardStack.pop();
  if (next !== undefined) {
    leavePage();
    stack.push(next);
    void render();
  }
}

function play(itemId: string, resume: boolean, options: PlayOptions = {}): void {
  const queue: readonly string[] = options.queue ?? [];
  player.open();
  api
    .play(itemId, resume, options.sourceId ?? null)
    .then((info: NowPlaying): void => player.started(info, queue))
    .catch((error: unknown): void => {
      player.close();
      notify(errorMessage(error));
    });
}

// The header exists once, for the whole life of the window. It is also the title bar: the
// window has no native frame, so it carries the window buttons and can be dragged.
const backButton: HTMLButtonElement = iconButton("back", "Back (Alt+←)", back);
const forwardButton: HTMLButtonElement = iconButton("arrowRight", "Forward (Alt+→)", forward);
const tabsHost: HTMLElement = h("nav", "tabs-nav");
const sessionHost: HTMLElement = h("div", "header-session");
tabsHost.setAttribute("aria-label", "Main");
draggable(byId("titlebar")).replaceChildren(
  h("div", "header-nav", backButton, forwardButton),
  tabsHost,
  draggable(h("span", "spacer")),
  sessionHost,
  windowControls(),
);

function updateHeader(): void {
  const signedIn: boolean = session !== null && !addingAccount;
  backButton.hidden = forwardButton.hidden = !signedIn;
  backButton.disabled = stack.length < 2;
  forwardButton.disabled = forwardStack.length === 0;
  if (!signedIn) {
    tabsHost.replaceChildren();
    sessionHost.replaceChildren();
  }
}

/** Ends the session on screen; another saved account takes over when there is one. */
function leaveSession(next: SessionInfo | null): void {
  session = null;
  shell = null;
  stack = [HOME];
  forwardStack = [];
  forgetWatchState();
  if (next === null) {
    void render();
  } else {
    signIn(next);
  }
}

function signOut(): void {
  api
    .logout()
    .then(leaveSession)
    .catch((error: unknown): void => {
      notify(errorMessage(error));
      leaveSession(null);
    });
}

function addAccount(): void {
  addingAccount = true;
  void render();
}

function cancelAddAccount(): void {
  if (session !== null) {
    signIn(session);
  }
}

function switchAccount(index: number): void {
  api
    .switchAccount(index)
    .then(signIn)
    .catch((error: unknown): void => notify(errorMessage(error)));
}

function createShell(info: SessionInfo): Shell {
  const search: HTMLInputElement = h("input", "input search-input");
  search.type = "search";
  search.placeholder = "Search";
  search.setAttribute("aria-label", "Search movies and shows");
  const form: HTMLFormElement = h("form", "search", icon("search"), search, h("kbd", "kbd", "/"));
  form.setAttribute("role", "search");
  form.addEventListener("submit", (event: SubmitEvent): void => {
    event.preventDefault();
    const term: string = search.value.trim();
    if (term !== "") {
      navigate({ name: "search", term });
    }
  });

  function tab(label: string, route: Route): Tab {
    return { route, element: button("nav-link", (): void => navigate(route), label) };
  }
  const tabs: Tab[] = [tab("Home", HOME), tab("Favorites", { name: "favorites" }), tab("Stats", { name: "stats" }), tab("Settings", { name: "settings" })];
  tabsHost.replaceChildren(...tabs.map((entry: Tab): HTMLButtonElement => entry.element));

  const avatar: HTMLElement = h("span", "avatar", info.userName.slice(0, 1), h("span", "status"));
  avatar.title = info.userName;
  sessionHost.replaceChildren(form, avatar, iconButton("logout", "Sign out", signOut));

  return {
    main: h("main", "content"),
    search,
    update(route: Route): void {
      for (const entry of tabs) {
        if (entry.route.name === route.name) {
          entry.element.setAttribute("aria-current", "page");
        } else {
          entry.element.removeAttribute("aria-current");
        }
      }
      // Never touch what the user is typing.
      if (document.activeElement !== search) {
        search.value = route.name === "search" ? route.term : "";
      }
    },
  };
}

/** Starts a session: builds its shell once. */
function signIn(info: SessionInfo): void {
  const created: Shell = createShell(info);
  // Also reached when switching accounts: nothing of the previous one may stay on screen.
  addingAccount = false;
  stack = [HOME];
  forwardStack = [];
  forgetWatchState();
  session = info;
  shell = created;
  root.replaceChildren(created.main);
  void render();
}

/**
 * Replaces the page content at once; the fade is plain CSS on the new content. The View
 * Transitions API is avoided on purpose: it delays the DOM update until the next painted
 * frame, which does not come while the window is covered.
 */
function swap(main: HTMLElement, view: HTMLElement, scrollY: number): void {
  main.replaceChildren(view);
  main.scrollTop = scrollY;
}

async function render(): Promise<void> {
  const token: number = ++renderToken;
  const info: SessionInfo | null = session;
  const frame: Shell | null = shell;
  updateHeader();
  if (info === null || frame === null || addingAccount) {
    root.replaceChildren(loginView(signIn, addingAccount ? cancelAddAccount : null));
    return;
  }
  const route: Route = currentRoute();
  const key: string = routeKey(route);
  const main: HTMLElement = frame.main;
  frame.update(route);

  const cached: CachedView | undefined = cache.get(key);
  if (cached !== undefined) {
    swap(main, cached.element, cached.scrollY);
    return;
  }
  swap(main, skeletonView(route), 0);
  const context: AppContext = {
    session: info,
    navigate,
    play,
    notify,
    addAccount,
    switchAccount,
    invalidate: (): void => {
      // Keep the page on screen; drop the others so they reload with the new state.
      const shown: CachedView | undefined = cache.get(routeKey(currentRoute()));
      forgetWatchState();
      if (shown !== undefined) {
        cache.set(routeKey(currentRoute()), shown);
      }
    },
  };
  try {
    const view: HTMLElement = await buildView(context, route);
    // Only the latest navigation may draw: a slow earlier page must not replace it.
    if (token === renderToken) {
      cache.set(key, { element: view, scrollY: 0 });
      swap(main, view, 0);
    }
  } catch (error: unknown) {
    if (token === renderToken) {
      const retry: HTMLButtonElement = button("button", (): void => void render(), "Retry");
      main.replaceChildren(
        h("div", "empty", h("p", "empty-title", "Could not load this page"), h("p", "muted", errorMessage(error)), retry),
      );
    }
  }
}

function isPlaying(): boolean {
  return document.documentElement.classList.contains("playing");
}

document.addEventListener("keydown", (event: KeyboardEvent): void => {
  if (isPlaying()) {
    return;
  }
  const typing: boolean = event.target instanceof HTMLInputElement;
  if (event.key === "/" && !typing && shell !== null) {
    event.preventDefault();
    shell.search.focus();
  } else if (event.key === "ArrowLeft" && event.altKey) {
    back();
  } else if (event.key === "ArrowRight" && event.altKey) {
    forward();
  }
});
window.addEventListener("mouseup", (event: MouseEvent): void => {
  if (isPlaying()) {
    return;
  }
  if (event.button === MOUSE_BACK_BUTTON) {
    event.preventDefault();
    back();
  } else if (event.button === MOUSE_FORWARD_BUTTON) {
    event.preventDefault();
    forward();
  }
});

// The Discord switch lives in the settings of the UI: tell the app where it stands.
api.setDiscordEnabled(loadPrefs().discord).catch((): void => undefined);

// At launch: come back with the saved session when there is one, else show the sign-in page.
updateHeader();
root.replaceChildren(h("div", "splash", h("span", "spinner")));
api
  .restoreSession()
  .then((info: SessionInfo | null): void => {
    if (info === null) {
      void render();
    } else {
      signIn(info);
    }
  })
  .catch((error: unknown): void => {
    void render();
    notify(errorMessage(error));
  });
