// The sign-in page. Nothing typed here is stored: not the address, not the password.

import * as api from "./api.ts";
import { h } from "./dom.ts";
import { errorMessage } from "./format.ts";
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

export function loginView(onSignedIn: (session: SessionInfo) => void): HTMLElement {
  const address: Field = field("Server address", "text", "address", "off", "http://192.168.1.10:8096");
  const user: Field = field("User name", "text", "username", "username", "");
  const password: Field = field("Password", "password", "password", "current-password", "");
  address.input.required = true;
  user.input.required = true;

  const error: HTMLElement = h("p", "form-error");
  error.setAttribute("role", "alert");
  error.hidden = true;
  const submit: HTMLButtonElement = h("button", "button primary wide", "Sign in");
  submit.type = "submit";

  const form: HTMLFormElement = h(
    "form",
    "login-card",
    h("div", "login-head", h("span", "logo", "G"), h("h1", "", "Sign in to Jellyfin")),
    address.label,
    user.label,
    password.label,
    error,
    submit,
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
