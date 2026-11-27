import assert from "node:assert/strict";
import { test } from "node:test";

import { knownLook } from "./theme.ts";

test("knownLook keeps a listed colour", (): void => {
  assert.deepEqual(knownLook({ colour: "teal" }), { colour: "teal" });
});

test("knownLook replaces a removed colour with the first one listed", (): void => {
  assert.deepEqual(knownLook({ colour: "violet" }), { colour: "indigo" });
});
