import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { memoryMediaCache } from "./helpers/media-cache.mjs";
import { createRequestScheduler } from "../src/lib/request-scheduler.ts";

function load(file, mocks, globals = {}) {
  const output = ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("require", "exports", ...Object.keys(globals), output)(
    (name) => {
      assert.ok(name in mocks, `Unexpected dependency: ${name}`);
      return mocks[name];
    },
    exports,
    ...Object.values(globals),
  );
  return exports;
}

const KITSU_ID = 11459;
const ANILIST_ID = 21450;
const DOWN = Symbol("network failure");
const HTTP_500 = Symbol("server error");
const UNREADABLE = Symbol("answer that cannot be read");

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

function armAnswer(arm) {
  if (arm === DOWN) throw new Error("socket hang up");
  if (arm === HTTP_500) return json({}, 500);
  // ARM answers 200 with null for an id it does not know.
  return json(arm == null ? null : { anilist: arm });
}

function anizipAnswer(anizip) {
  if (anizip === DOWN) throw new Error("socket hang up");
  if (anizip === HTTP_500) return json({}, 500);
  // AniZip answers 404 for an id it does not know.
  if (anizip == null) return json({}, 404);
  return json({ mappings: { kitsu_id: KITSU_ID, anilist_id: anizip } });
}

function kitsuAnswer(kitsu) {
  if (kitsu === DOWN) throw new Error("socket hang up");
  if (kitsu === HTTP_500) return json({}, 500);
  const row = {
    type: "mappings",
    attributes: { externalSite: "anilist/anime", externalId: String(ANILIST_ID) },
    relationships: { item: { data: { type: "anime", id: String(KITSU_ID) } } },
  };
  // A page that announces more rows cannot be trusted to hold the whole answer.
  if (kitsu === UNREADABLE) return json({ data: [row], links: { next: "/more" } });
  // Kitsu answers an empty list for an anime without mappings.
  return json({ data: kitsu == null ? [] : [row] });
}

/**
 * Each service answers with the AniList id it knows, null when it answers
 * without one, or one of the failures above. The mapping, AniZip and Kitsu
 * modules are the real ones; only the network and storage under them are
 * replaced.
 */
function harness({ arm = null, anizip = null, kitsu = null }) {
  const asked = [];
  const safeFetch = async (url) => {
    const host = new URL(url).hostname;
    if (host === "relations.yuna.moe") return asked.push("arm") && armAnswer(arm);
    if (host === "api.ani.zip") return asked.push("anizip") && anizipAnswer(anizip);
    if (host === "kitsu.io") return asked.push("kitsu") && kitsuAnswer(kitsu);
    assert.fail(`Unexpected request to ${host}`);
  };
  const identityDb = {
    animeDbReadProvider: async () => null,
    animeDbWriteProvider: async () => true,
    animeDbWriteEntries: () => {},
    animeDbWriteEpisodes: () => {},
  };
  const globals = { AbortSignal: { timeout: () => undefined } };
  const anizipModule = load("src/lib/providers/anizip.ts", {
    "@/lib/metadata-policy": { addonOnlyMetadata: () => false },
    "@/lib/safe-fetch": { safeFetch },
    "@/lib/anime-cw-ids": { recordAnimeCwId() {}, recordAnilistMalAlias() {} },
    "@/lib/anime-identity-db": identityDb,
  });
  const kitsuModule = load(
    "src/lib/providers/kitsu.ts",
    {
      "@/lib/metadata-policy": { addonOnlyMetadata: () => false },
      "@/lib/cache": {
        lruGet: (map, key) => map.get(key),
        lruSet: (map, key, value) => map.set(key, value),
      },
      "@/lib/maintenance": { registerEvictable() {} },
      "@/lib/safe-fetch": { safeFetch },
      "@/lib/addons-store/adult-filter": { adultContentHidden: () => false },
      "@/lib/episode-text-language": { episodeTextLanguage: () => "en" },
      "@/lib/request-scheduler": { createRequestScheduler },
      "@/lib/media-cache": memoryMediaCache(),
      "./source-fingerprint": { sourceFingerprint: (value) => JSON.stringify(value) },
    },
    globals,
  );
  const mapping = load(
    "src/lib/providers/anime-mapping.ts",
    {
      "@/lib/providers/anizip": anizipModule,
      "@/lib/providers/kitsu": kitsuModule,
      "./kitsu-mapping": load("src/lib/providers/kitsu-mapping.ts", { "./kitsu": kitsuModule }),
      "@/lib/safe-fetch": { safeFetch },
      "@/lib/streams/anime-identity-core": {},
      "@/lib/anime-identity-db": identityDb,
      "./mapping-store": {
        mappingStore: () => {
          const map = new Map();
          return {
            ready: Promise.resolve(),
            get: (key) => map.get(key),
            set: (key, value) => map.set(key, value),
          };
        },
      },
    },
    { ...globals, localStorage: { getItem: () => null } },
  );
  return { asked, confirmed: () => mapping.kitsuToAnilistConfirmed(KITSU_ID), mapping };
}

test("an id the first service knows is returned without asking the others", async () => {
  const h = harness({ arm: ANILIST_ID });
  assert.equal(await h.confirmed(), ANILIST_ID);
  assert.deepEqual(h.asked, ["arm"]);
});

test("null is a verdict only when every service answered and none knows an id", async () => {
  const h = harness({});
  assert.equal(await h.confirmed(), null);
  assert.deepEqual(h.asked, ["arm", "anizip", "kitsu"]);
});

for (const failure of [DOWN, HTTP_500]) {
  for (const service of ["arm", "anizip", "kitsu"]) {
    test(`${service} failing (${failure.description}) is not a verdict when the others know no id`, async () => {
      const h = harness({ [service]: failure });
      await assert.rejects(h.confirmed(), /unavailable/);
      assert.deepEqual(h.asked, ["arm", "anizip", "kitsu"], "each service is asked exactly once");
    });
  }
}

test("a failing service does not hide an id a later one knows", async () => {
  const viaAnizip = harness({ arm: DOWN, anizip: ANILIST_ID });
  assert.equal(await viaAnizip.confirmed(), ANILIST_ID);
  const viaKitsu = harness({ arm: HTTP_500, anizip: DOWN, kitsu: ANILIST_ID });
  assert.equal(await viaKitsu.confirmed(), ANILIST_ID);
});

test("an answer from Kitsu that cannot be read counts as no id, as in the best-effort lookup", async () => {
  const h = harness({ kitsu: UNREADABLE });
  assert.equal(await h.confirmed(), null);
  assert.equal(await h.mapping.kitsuToAnilist(KITSU_ID), null);
});

test("the best-effort lookup keeps answering null when every service fails", async () => {
  const h = harness({ arm: DOWN, anizip: DOWN, kitsu: DOWN });
  assert.equal(await h.mapping.kitsuToAnilist(KITSU_ID), null);
});
