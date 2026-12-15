// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import assert from "node:assert/strict";
// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import test from "node:test";
// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import { setImmediate as flush } from "node:timers/promises";
import type { Addon } from "../src/lib/addons.ts";
import { MANUAL_SUBTITLE_TIMEOUTS, searchSubtitles } from "../src/lib/subtitles/search.ts";
import {
  filterTracksByPreferredLanguage,
  isKnownLanguage,
  isPlausibleLang,
} from "../src/lib/subtitles/language.ts";
import { subtitleLanguage } from "../src/lib/local-library/player-src.ts";

const src = readFileSync(
  new URL("../src/lib/subtitles/providers/addons.ts", import.meta.url),
  "utf8",
);

test("an addon that declares subtitles is never dropped for manifest metadata", () => {
  assert.match(src, /function declaresSubtitles/, "needs a resource-level check");
  assert.match(
    src,
    /if \(!declaresSubtitles\(addon\)\) return null;/,
    "only addons without the subtitles resource may be skipped",
  );
  const pick = src.slice(src.indexOf("function pickAddonId"), src.indexOf("function extraSegment"));
  const lastReturn = pick.lastIndexOf("return best;");
  assert.ok(lastReturn > 0, "pickAddonId must fall through to a best-effort id");
});

test("the strict manifest match is still tried first", () => {
  const pick = src.slice(src.indexOf("function pickAddonId"), src.indexOf("function extraSegment"));
  const strict = pick.indexOf("addonAccepts(addon");
  const permissive = pick.indexOf("declaresSubtitles(addon)");
  assert.ok(strict >= 0 && permissive >= 0);
  assert.ok(strict < permissive, "advertised ids must win before falling back");
});

test("addons providing no subtitles resource are still excluded", () => {
  assert.match(src, /if \(!declaresSubtitles\(addon\)\) return null;/);
});

const modal = readFileSync(
  new URL("../src/components/player/subtitle-menu/search-section.tsx", import.meta.url),
  "utf8",
);

test("the player subtitle modal passes the playing content ids to addons", () => {
  assert.match(
    modal,
    /candidateIds: playing\?\.candidateIds/,
    "anime and non-imdb ids must reach addons",
  );
  assert.match(modal, /stremioId: playing\?\.stremioId/, "stremioId is the addon fallback id");
});

test("the modal only reuses playing ids when the target is what is playing", () => {
  assert.match(modal, /isPlayingTarget\(tgt, playingTarget\) \? playbackContext : null/);
  assert.doesNotMatch(
    modal,
    /!isOverride \? playbackContext/,
    "isOverride is stale inside run(), the target must be compared directly",
  );
});

const source = readFileSync(
  new URL("../src/lib/subtitles/addon-source.ts", import.meta.url),
  "utf8",
);

test("one slow addon manifest cannot drop every other local addon", () => {
  assert.doesNotMatch(
    source,
    /withSubtitleTimeout\(\s*Promise\.all\(/,
    "a shared timeout around Promise.all loses all locals when one hangs",
  );
  assert.match(source, /localOnly\.map\(\(l\): Promise<Addon \| null> =>/);
});

test("a cached manifest resolves without any network wait", () => {
  assert.match(source, /if \(l\.manifest\)\s*return Promise\.resolve\(/);
});

const fetchIntoPlayer = readFileSync(
  new URL("../src/lib/subtitles/fetch-into-player.ts", import.meta.url),
  "utf8",
);
const subtitleMenu = readFileSync(
  new URL("../src/components/player/subtitle-menu.tsx", import.meta.url),
  "utf8",
);
const subtitleModal = readFileSync(
  new URL("../src/components/popups/subtitle-modal.tsx", import.meta.url),
  "utf8",
);
const subtitlePanelSize = readFileSync(
  new URL("../src/components/player/subtitle-menu/panel-size.ts", import.meta.url),
  "utf8",
);

function subtitleAddon(name: string): Addon {
  return {
    transportUrl: `https://${name}.example.test/u/config/manifest.json`,
    manifest: { id: name, name, resources: ["subtitles"], types: ["movie"] },
  };
}

const query = { imdbId: "tt1375666", filename: "Inception.mkv", langs: ["ar"] };
const options = {
  addons: [subtitleAddon("slow")],
  providers: { addons: true, opensubtitles: false },
  preferredLangs: ["ar"],
};

function tracks(label: string) {
  return Response.json({
    subtitles: [{ id: label, url: `https://cdn.example.test/${label}.srt`, lang: "ara", label }],
  });
}

test("a slow addon can return file-specific tracks after fallback starts while others stream in", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", (url: string) => {
    requests.push(url);
    if (url.includes("fast.example.test")) return Promise.resolve(tracks("fast"));
    return new Promise<Response>((resolve) => {
      if (url.includes("filename=")) setTimeout(() => resolve(tracks("hinted")), 9_000);
    });
  });
  const partial: number[] = [];
  const search = searchSubtitles(query, {
    ...options,
    ...MANUAL_SUBTITLE_TIMEOUTS,
    addons: [...options.addons, subtitleAddon("fast")],
    onPartial: (rows) => partial.push(rows.length),
  });
  await flush();
  assert.deepEqual(partial, [1]);
  t.mock.timers.tick(4_000);
  await flush();
  assert.deepEqual(
    requests.filter((url) => url.includes("slow.example.test")),
    [
      "https://slow.example.test/u/config/subtitles/movie/tt1375666/filename=Inception.mkv.json",
      "https://slow.example.test/u/config/subtitles/movie/tt1375666.json",
    ],
  );
  t.mock.timers.tick(5_000);
  await flush();
  assert.deepEqual(partial, [1, 2]);
  const rows = await search;
  assert.equal(rows.find((row) => row.label === "hinted")?.lang, "ar");
});

test("an empty fallback cannot discard an in-flight filename match", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  t.mock.method(globalThis, "fetch", (url: string) =>
    url.includes("filename=")
      ? new Promise<Response>((resolve) => setTimeout(() => resolve(tracks("hinted")), 7_690))
      : Promise.resolve(Response.json({ subtitles: [] })),
  );
  const search = searchSubtitles(query, { ...options, timeoutMs: 8_000 });
  t.mock.timers.tick(2_666);
  await flush();
  t.mock.timers.tick(5_024);
  assert.equal((await search)[0]?.label, "hinted");
});

test("a bare response can win when the filename request stalls", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  t.mock.method(globalThis, "fetch", (url: string) =>
    url.includes("filename=") ? new Promise(() => {}) : Promise.resolve(tracks("bare")),
  );
  const search = searchSubtitles(query, options);
  t.mock.timers.tick(4_000);
  assert.equal((await search)[0]?.label, "bare");
});

test("both requests share the original addon deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const fetch = t.mock.method(globalThis, "fetch", () => new Promise(() => {}));
  const search = searchSubtitles(query, { ...options, timeoutMs: 6_000 });
  t.mock.timers.tick(2_000);
  await flush();
  assert.equal(fetch.mock.callCount(), 2);
  t.mock.timers.tick(4_000);
  assert.deepEqual(await search, []);
});

test("automatic subtitle loading limits each preferred language independently", () => {
  assert.match(fetchIntoPlayer, /const EXTRA_TRACKS_PER_LANGUAGE = 15/);
  assert.match(fetchIntoPlayer, /spreadBySourcePerLanguage\(/);
  assert.match(
    fetchIntoPlayer,
    /spreadBySourcePerLanguage\(eagerPool, consumed, EXTRA_TRACKS_PER_LANGUAGE\)/,
  );
});

test("the subtitle menu only keeps configured languages", () => {
  const tracks = [
    { id: "en", lang: "eng" },
    { id: "ar", lang: "Arabic" },
    { id: "es", lang: "spa" },
    { id: "fr", lang: "French" },
    { id: "untagged" },
  ];
  assert.deepEqual(
    filterTracksByPreferredLanguage(tracks, ["English", "Arabic"]).map((track) => track.id),
    ["en", "ar", "untagged"],
  );
});

test("release suffixes are not mistaken for subtitle language tags", () => {
  assert.equal(isKnownLanguage("eng"), true);
  assert.equal(isKnownLanguage("en"), true);
  assert.equal(isKnownLanguage("in"), true);
  const video = "/movies/The.Imitation.Game.2014-Pahe.in.mkv";
  assert.equal(subtitleLanguage(video, "/movies/The.Imitation.Game.2014-Pahe.in.srt"), undefined);
  assert.equal(subtitleLanguage(video, "/movies/The.Imitation.Game.2014-Pahe.in.en.srt"), "en");
  assert.equal(subtitleLanguage(video, "/movies/The.Imitation.Game.2014-Pahe.in.in.srt"), "id");
});

test("a long generated translation offer survives the addon language filter", () => {
  // SubMaker's target list includes labels far beyond the short-label cap
  // ("Spanish (Latin America) (SPN)"); dropping them hid the offer entirely.
  assert.equal(isPlausibleLang("Make Spanish (Latin America) (SPN)"), true);
  assert.equal(isPlausibleLang("Make Spanish (Latin America)"), true);
  assert.equal(isPlausibleLang("Make Chinese (Simplified)"), true);
  assert.equal(isPlausibleLang("Make Portuguese (Brazil)"), true);
  assert.equal(isPlausibleLang("Make Spanish (ESP)"), true);
  assert.equal(isPlausibleLang("Translation failed, try again"), false);
  assert.equal(isPlausibleLang("x".repeat(65)), false);
});

test("the configured languages reach the separate subtitle popup", () => {
  assert.match(
    subtitleMenu,
    /buildOverlayState\(propsRef\.current, preferredLanguages, subtitleContext\)/,
  );
  assert.match(subtitleModal, /preferredLanguages=\{state\.preferredLanguages\}/);
});

test("subtitle popup fills compact players while staying above the controls", () => {
  assert.match(subtitleMenu, /fixed end-14 bottom-\[150px\]/);
  assert.match(subtitleModal, /mb-\[84px\] me-\[56px\]/);
  assert.match(subtitleMenu, /<ResizableSubtitlePanel className="fixed end-14/);
  assert.match(
    subtitlePanelSize,
    /DEFAULT_SUBTITLE_PANEL_SIZE[^=]*= \{ width: 560, height: 460 \}/,
  );
  assert.doesNotMatch(subtitleMenu, /flex h-\[460px\].*w-\[560px\]/);
  assert.doesNotMatch(subtitleModal, /me-\[120px\]/);
});

test("every anchored player popup shares one anchor", () => {
  const root = new URL("../src/components/player/", import.meta.url);
  const drifted: string[] = [];
  const walk = (dir: URL) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        walk(new URL(`${e.name}/`, dir));
      } else if (e.name.endsWith(".tsx")) {
        const at = new URL(e.name, dir);
        const src = readFileSync(at, "utf8");
        const hit = src.match(/fixed end-\S+ bottom-\[\d+px\]/);
        if (hit && hit[0] !== "fixed end-14 bottom-[150px]") drifted.push(`${e.name} ${hit[0]}`);
      }
    }
  };
  walk(root);
  assert.deepEqual(drifted, []);
});
