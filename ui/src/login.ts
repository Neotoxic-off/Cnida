// The sign-in page. Nothing typed here is stored: not the address, not the password.

import * as api from "./api.ts";
import { button, h } from "./dom.ts";
import { errorMessage, isUnencrypted } from "./format.ts";
import type { SessionInfo } from "./types.ts";

interface Field {
  readonly label: HTMLLabelElement;
  readonly input: HTMLInputElement;
}

function field(
  labelText: string,
  type: string,
  name: string,
  autocomplete: AutoFill,
  placeholder: string,
): Field {
  const input: HTMLInputElement = h("input", "input");
  input.type = type;
  input.name = name;
  input.autocomplete = autocomplete;
  input.placeholder = placeholder;
  input.spellcheck = false;
  const label: HTMLLabelElement = h("label", "field", h("span", "field-label", labelText), input);
  return { label, input };
}

const QUICK_CONNECT_POLL_MS: number = 2000;

/** `onCancel` is set when the page was opened to add an account: there is a way back. */
export function loginView(
  onSignedIn: (session: SessionInfo) => void,
  onCancel: (() => void) | null,
): HTMLElement {
  const address: Field = field("Server address", "text", "address", "off", "http://192.168.1.10:8096");
  const user: Field = field("User name", "text", "username", "username", "");
  const password: Field = field("Password", "password", "password", "current-password", "");
  address.input.required = true;
  user.input.required = true;
  const plainText: HTMLElement = h("p", "field-note", "Not encrypted: your password and token travel in clear text. Use https:// when you can.");
  plainText.hidden = true;
  plainText.id = "address-note";
  address.input.setAttribute("aria-describedby", plainText.id);
  address.input.addEventListener("input", (): void => {
    plainText.hidden = !isUnencrypted(address.input.value);
  });

  const error: HTMLElement = h("p", "form-error");
  error.setAttribute("role", "alert");
  error.hidden = true;
  const submit: HTMLButtonElement = h("button", "button primary wide", "Sign in");
  submit.type = "submit";

  // Quick Connect: no password typed here, the sign-in is approved from another device.
  const code: HTMLElement = h("div", "quick-code");
  code.setAttribute("aria-live", "polite");
  code.hidden = true;
  const quick: HTMLButtonElement = button("button wide", startQuickConnect, "Use Quick Connect");

  function fail(reason: unknown): void {
    error.textContent = errorMessage(reason);
    error.hidden = false;
    code.hidden = true;
    quick.disabled = false;
  }

  function poll(): void {
    window.setTimeout((): void => {
      // The page was left, or the user signed in with a password meanwhile.
      if (!form.isConnected) {
        return;
      }
      api
        .quickConnectPoll()
        .then((info: SessionInfo | null): void => {
          if (info === null) {
            poll();
          } else {
            onSignedIn(info);
          }
        })
        .catch(fail);
    }, QUICK_CONNECT_POLL_MS);
  }

  function startQuickConnect(): void {
    if (!address.input.reportValidity()) {
      return;
    }
    quick.disabled = true;
    error.hidden = true;
    api
      .connect(address.input.value)
      .then((): Promise<string> => api.quickConnectStart())
      .then((digits: string): void => {
        code.replaceChildren(
          h("span", "quick-digits", digits),
          h("span", "muted", "On a device where you are signed in, open Jellyfin, go to Quick Connect and enter this code."),
        );
        code.hidden = false;
        poll();
      })
      .catch(fail);
  }

  const form: HTMLFormElement = h(
    "form",
    "login-card",
    h("div", "login-head", h("span", "logo", "G"), h("h1", "", "Sign in to Jellyfin")),
    address.label,
    plainText,
    user.label,
    password.label,
    error,
    submit,
    quick,
    code,
    onCancel === null ? null : button("button wide", onCancel, "Cancel"),
    h("p", "form-note", "You stay signed in on this PC until you sign out. Your password is never stored."),
  );
  form.addEventListener("submit", (event: SubmitEvent): void => {
    event.preventDefault();
    submit.disabled = true;
    submit.textContent = "Signing in…";
    error.hidden = true;
    api
      .connect(address.input.value)
      .then((): Promise<SessionInfo> => api.login(user.input.value, password.input.value))
      .then(onSignedIn)
      .catch((reason: unknown): void => {
        error.textContent = errorMessage(reason);
        error.hidden = false;
      })
      .finally((): void => {
        password.input.value = "";
        submit.disabled = false;
        submit.textContent = "Sign in";
      });
  });
  queueMicrotask((): void => address.input.focus());
  return h("div", "login", form);
}
