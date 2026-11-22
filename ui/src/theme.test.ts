import assert from "node:assert/strict";
import { test } from "node:test";

import { knownLook } from "./theme.ts";

test("knownLook keeps a listed theme and colour", (): void => {
  assert.deepEqual(knownLook({ theme: "paper", colour: "teal" }), { theme: "paper", colour: "teal" });
});

test("knownLook replaces a removed theme with the first one listed", (): void => {
  assert.deepEqual(knownLook({ theme: "gone", colour: "teal" }), { theme: "aurora", colour: "teal" });
});

test("knownLook replaces a removed colour with the first one listed", (): void => {
  assert.deepEqual(knownLook({ theme: "paper", colour: "gone" }), { theme: "paper", colour: "red" });
});
