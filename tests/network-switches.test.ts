import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import "./_localstorage-stub.ts";
import { DEFAULT } from "../src/lib/settings/defaults.ts";
import { parseStoredSettings } from "../src/lib/settings/load.ts";
import { serializeSettings } from "../src/lib/settings/profile-store.ts";

const flags = (raw: string | null) => {
  const { serveWebUi, remoteControlEnabled } = parseStoredSettings(raw).settings;
  return { serveWebUi, remoteControlEnabled };
};

test("a profile from before the split keeps both the web app and remote access", () => {
  const both = { serveWebUi: true, remoteControlEnabled: true };
  assert.deepEqual(flags(JSON.stringify(both)), both);
  assert.deepEqual(flags(JSON.stringify({ serveWebUi: true })), both);
  assert.deepEqual(flags(JSON.stringify({ remoteControlEnabled: true })), both);
  assert.deepEqual(flags("{}"), { serveWebUi: false, remoteControlEnabled: false });
});

test("each switch keeps its own value after the split", () => {
  for (const [serveWebUi, remoteControlEnabled] of [
    [false, true],
    [true, false],
  ]) {
    const saved = serializeSettings({ ...DEFAULT, serveWebUi, remoteControlEnabled });
    assert.deepEqual(flags(saved), { serveWebUi, remoteControlEnabled });
  }
});

test("turning on pairing from a TV or phone screen does not publish the web app", () => {
  for (const path of [
    "src/views/big-picture/bp-phone-typing.tsx",
    "src/views/big-picture/onboarding/bp-handoff-context.tsx",
  ]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.match(source, /update\(\{ remoteControlEnabled: true \}\)/, path);
    assert.doesNotMatch(source, /serveWebUi/, path);
  }
});
