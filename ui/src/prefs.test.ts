import assert from "node:assert/strict";
import { test } from "node:test";

import { languagesFor, withShowLanguage, type Prefs } from "./prefs.ts";

const base: Prefs = {
  audioLang: "eng",
  subtitleLang: "off",
  showLanguages: { s1: { subtitleLang: "fre" } },
  startFullscreen: false,
  autoplayNext: true,
  discordOptIn: false,
  colour: "indigo",
};

test("languagesFor uses the settings for a movie and for a show with no choice", (): void => {
  const expected: { audioLang: string; subtitleLang: string } = { audioLang: "eng", subtitleLang: "off" };
  assert.deepEqual(languagesFor(base, null), expected);
  assert.deepEqual(languagesFor(base, "other"), expected);
});

test("languagesFor lets a show's own choice win over the settings", (): void => {
  assert.deepEqual(languagesFor(base, "s1"), { audioLang: "eng", subtitleLang: "fre" });
});

test("languagesFor ignores damaged saved show choices", (): void => {
  const damaged: Prefs = { ...base, showLanguages: null as unknown as Prefs["showLanguages"] };
  assert.deepEqual(languagesFor(damaged, "s1"), { audioLang: "eng", subtitleLang: "off" });
});

test("withShowLanguage keeps other shows and the show's other language", (): void => {
  const withTwo: Prefs = { ...base, showLanguages: { ...base.showLanguages, s2: { audioLang: "jpn" } } };
  assert.deepEqual(withShowLanguage(withTwo, "s1", { audioLang: "jpn" }), {
    showLanguages: { s1: { subtitleLang: "fre", audioLang: "jpn" }, s2: { audioLang: "jpn" } },
  });
});
