import assert from "node:assert/strict";
import test from "node:test";
import { ctcModelLanguages } from "@storyteller/ghost-story/constants";
import { READ_ALOUD_LANGUAGES, READ_ALOUD_QUARTZNET_LANGUAGES } from "@bookorbit/types";
import { mmsLanguage, quartznetLanguage } from "../dist/validation.js";

test("the worker accepts every language the server offers for MMS", () => {
  assert.deepEqual(
    READ_ALOUD_LANGUAGES.filter((code) => !mmsLanguage(code)),
    [],
  );
});

test("the QuartzNet languages are the QuartzNet models Storyteller ships", () => {
  assert.deepEqual([...READ_ALOUD_QUARTZNET_LANGUAGES].sort(), [...ctcModelLanguages("quartznet15x5")].sort());
  assert.ok(READ_ALOUD_QUARTZNET_LANGUAGES.every((code) => quartznetLanguage(code) === code));
});

test("the offered languages are written the way Intl.Locale writes them, so a lookup finds them", () => {
  assert.deepEqual(
    READ_ALOUD_LANGUAGES.filter((code) => new Intl.Locale(code).language !== code),
    [],
  );
});

test("MMS accepts the tags Storyteller lists under another code", () => {
  for (const tag of ["fil", "tl", "jv", "jw", "nb-NO", "no"]) assert.equal(mmsLanguage(tag), true, tag);
  assert.equal(mmsLanguage("gd"), false);
});
