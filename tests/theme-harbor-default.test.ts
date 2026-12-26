// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import assert from "node:assert/strict";
// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import test from "node:test";
import "./_localstorage-stub.ts";
import { parseStoredSettings } from "../src/lib/settings/load.ts";
import { DEFAULT_THEME, resolveTokens, THEME_PRESETS } from "../src/lib/theme.ts";

// What the default flip makes true (harbor becomes the default, cool-grey becomes Harbor Classic).

test("harbor is the default and the old default is Harbor Classic", () => {
  assert.equal(DEFAULT_THEME.preset, "harbor");
  // The global pair stays the old one: harbor forces its own, other themes keep theirs.
  assert.equal(DEFAULT_THEME.fontPair, "sentient-switzer");
  assert.equal(THEME_PRESETS["cool-grey"].name, "Harbor Classic");
  assert.equal(THEME_PRESETS["cool-grey"].tokens["--color-canvas"], "oklch(0.18 0.004 260)");
});

test("an unknown or missing preset shows the default's colours", () => {
  assert.deepEqual(
    resolveTokens({ ...DEFAULT_THEME, preset: "user:gone" }),
    THEME_PRESETS.harbor.tokens,
  );
  assert.deepEqual(
    resolveTokens({ ...DEFAULT_THEME, preset: "custom", customColors: null }),
    THEME_PRESETS.harbor.tokens,
  );
});

test("a saved profile with an unknown preset loads as harbor", () => {
  const load = (theme: Record<string, unknown>) =>
    parseStoredSettings(JSON.stringify({ theme })).settings.theme;
  const lost = load({ preset: "no-such-theme", fontPair: "sentient-switzer", backgroundDim: 0.5 });
  assert.equal(lost.preset, "harbor");
  // Existing profiles are not moved: the stored old default and its font pair stay.
  const kept = load({ preset: "cool-grey", fontPair: "sentient-switzer", backgroundDim: 0.65 });
  assert.equal(kept.preset, "cool-grey");
  assert.equal(kept.fontPair, "sentient-switzer");
  // A new install has no blob and starts on harbor with the old global pair.
  assert.equal(parseStoredSettings(null).settings.theme.preset, "harbor");
  assert.equal(parseStoredSettings(null).settings.theme.fontPair, "sentient-switzer");
  // A blob with a missing pair also falls back to that pair, not to harbor's.
  assert.equal(load({ preset: "nord" }).fontPair, "sentient-switzer");
});
