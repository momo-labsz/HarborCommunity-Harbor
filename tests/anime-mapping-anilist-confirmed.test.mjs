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
const MAL_ID = 21451;
const ANIDB_ID = 1;
const HOUR = 60 * 60 * 1000;
const DOWN = Symbol("network failure");
const HTTP_500 = Symbol("server error");
const UNREADABLE = Symbol("answer that cannot be read");
// Kitsu splits the mappings over two pages; the AniList row is on the second.
const PAGED = Symbol("answer on two pages");
const LIMITED = Symbol("rate limited");

const errors = load("src/lib/anilist/errors.ts", {});

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

function armAnswer(arm) {
  if (arm === DOWN) throw new Error("socket hang up");
  if (arm === HTTP_500) return json({}, 500);
  // ARM answers 200 with null for an id it does not know; it names the MAL id `myanimelist`.
  return json(
    arm == null ? null : { anidb: 1, anilist: arm, myanimelist: MAL_ID, kitsu: KITSU_ID },
  );
}

function anizipAnswer(anizip) {
  if (anizip === DOWN) throw new Error("socket hang up");
  if (anizip === HTTP_500) return json({}, 500);
  // AniZip answers 404 for an id it does not know.
  if (anizip == null) return json({}, 404);
  return json({ mappings: { kitsu_id: KITSU_ID, anilist_id: anizip } });
}

function kitsuAnswer(kitsu, url) {
  if (kitsu === DOWN) throw new Error("socket hang up");
  if (kitsu === HTTP_500) return json({}, 500);
  const row = (site, id) => ({
    type: "mappings",
    attributes: { externalSite: site, externalId: String(id) },
    relationships: { item: { data: { type: "anime", id: String(KITSU_ID) } } },
  });
  const anilistRow = row("anilist/anime", ANILIST_ID);
  // An answer that says it holds more rows than it does cannot be trusted to be whole.
  if (kitsu === UNREADABLE) return json({ data: [anilistRow], meta: { count: 3 } });
  if (kitsu === PAGED) {
    const offset = Number(url.searchParams.get("page[offset]") ?? 0);
    const next = `https://kitsu.io/api/edge/anime/${KITSU_ID}/mappings?page%5Boffset%5D=1`;
    if (offset === 0)
      return json({
        data: [row("myanimelist/anime", MAL_ID)],
        links: { next },
        meta: { count: 2 },
      });
    if (offset === 1) return json({ data: [anilistRow], links: {}, meta: { count: 2 } });
    assert.fail(`Unexpected Kitsu page offset ${offset}`);
  }
  // Kitsu answers an empty list for an anime without mappings.
  return json({ data: kitsu == null ? [] : [anilistRow] });
}

function anilistAnswer(anilist) {
  if (anilist === undefined) assert.fail("AniList must not be asked");
  if (anilist === DOWN) throw new Error("network unavailable");
  if (anilist === LIMITED) throw new errors.AnilistApiError(429, "rate limited", 40_000);
  // AniList answers 404 with its own "Not Found." for an id it does not have.
  if (anilist == null)
    throw new errors.AnilistApiError(
      404,
      '{"errors":[{"message":"Not Found."}],"data":{"Media":null}}',
    );
  return { Media: { id: anilist } };
}

/**
 * Each service answers with the AniList id it knows, null when it answers
 * without one, or one of the failures above. The mapping, AniZip and Kitsu
 * modules are the real ones; only the network and storage under them are
 * replaced.
 */
function harness(
  { arm = null, anizip = null, kitsu = null, anilist, addonOnly = false },
  clock = { now: 0 },
) {
  const asked = [];
  const safeFetch = async (url) => {
    const parsed = new URL(url);
    const host = parsed.hostname;
    if (host === "relations.yuna.moe") return asked.push("arm") && armAnswer(arm);
    if (host === "api.ani.zip") return asked.push("anizip") && anizipAnswer(anizip);
    if (host === "kitsu.io") return asked.push("kitsu") && kitsuAnswer(kitsu, parsed);
    assert.fail(`Unexpected request to ${host}`);
  };
  // Stored answers outlive the in-memory caches, as the real identity database does.
  const stored = new Map();
  const identityDb = {
    animeDbReadProvider: async (key) => stored.get(key) ?? null,
    animeDbWriteProvider: async (record) => stored.set(record.key, record) && true,
    animeDbWriteEntries: () => {},
    animeDbWriteEpisodes: () => {},
  };
  const anilistClient = {
    AnilistApiError: errors.AnilistApiError,
    anilistRequest: async () => asked.push("anilist") && anilistAnswer(anilist),
  };
  const globals = {
    AbortSignal: { timeout: () => undefined },
    Date: { now: () => clock.now },
  };
  const anizipModule = load(
    "src/lib/providers/anizip.ts",
    {
      "@/lib/metadata-policy": { addonOnlyMetadata: () => addonOnly },
      "@/lib/safe-fetch": { safeFetch },
      "@/lib/anime-cw-ids": { recordAnimeCwId() {}, recordAnilistMalAlias() {} },
      "@/lib/anime-identity-db": identityDb,
    },
    { Date: { now: globals.Date.now, parse: Date.parse } },
  );
  const kitsuModule = load(
    "src/lib/providers/kitsu.ts",
    {
      "@/lib/metadata-policy": { addonOnlyMetadata: () => addonOnly },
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
      "@/lib/anilist/client": anilistClient,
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
  return {
    asked,
    confirmed: () => mapping.kitsuToAnilistConfirmed(KITSU_ID),
    mapping,
    anizip: anizipModule,
  };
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

test("an answer from Kitsu that cannot be read is no answer: no id is confirmed and no wait given", async () => {
  const h = harness({ kitsu: UNREADABLE });
  await assert.rejects(
    h.confirmed(),
    (error) => /unavailable/.test(error.message) && error.retryAfterMs === undefined,
  );
  assert.equal(
    await h.mapping.kitsuToAnilist(KITSU_ID),
    null,
    "the best-effort lookup answers null",
  );
});

test("the best-effort lookup keeps answering null when every service fails", async () => {
  const h = harness({ arm: DOWN, anizip: DOWN, kitsu: DOWN });
  assert.equal(await h.mapping.kitsuToAnilist(KITSU_ID), null);
});

test("ARM's MAL id answers a Kitsu or AniList lookup without asking anything else", async () => {
  const fromKitsu = harness({ arm: ANILIST_ID });
  assert.equal(await fromKitsu.mapping.kitsuToMal(KITSU_ID), MAL_ID);
  assert.deepEqual(fromKitsu.asked, ["arm"]);
  const fromAnilist = harness({ arm: ANILIST_ID });
  assert.equal(await fromAnilist.mapping.anilistToMal(ANILIST_ID), MAL_ID);
  assert.equal(await fromAnilist.mapping.anilistToMal(ANILIST_ID), MAL_ID);
  assert.deepEqual(fromAnilist.asked, ["arm"], "a repeated id is answered from the cache");
});

test("an ARM miss is remembered, then asked again after the short miss window", async () => {
  const clock = { now: 0 };
  const h = harness({ anizip: ANILIST_ID }, clock);
  await h.mapping.kitsuToAnilist(KITSU_ID);
  await h.mapping.kitsuToAnilist(KITSU_ID);
  assert.equal(h.asked.filter((s) => s === "arm").length, 1, "a fresh miss is not asked twice");
  clock.now = 7 * 60 * 60 * 1000;
  await h.mapping.kitsuToAnilist(KITSU_ID);
  assert.equal(
    h.asked.filter((s) => s === "arm").length,
    2,
    "a new cour gets its mapping within hours",
  );
});

test("an ARM miss for an AniList id is remembered, then asked again after the short miss window", async () => {
  const clock = { now: 0 };
  const h = harness({}, clock);
  await h.mapping.anilistToMal(ANILIST_ID);
  await h.mapping.anilistToMal(ANILIST_ID);
  assert.equal(h.asked.filter((s) => s === "arm").length, 1, "a fresh miss is not asked twice");
  clock.now = 7 * 60 * 60 * 1000;
  await h.mapping.anilistToMal(ANILIST_ID);
  assert.equal(h.asked.filter((s) => s === "arm").length, 2, "a miss is asked again within hours");
});

test("the MAL id resolver answers through the mapping and sends no request of its own", async () => {
  const mutations = load("src/lib/mal/mutations.ts", {
    "./client": { malRequest: () => assert.fail("no MAL request") },
    "@/lib/active-profile-id": { activeProfileId: () => "profile" },
    "./session": { getSession: () => null, subscribeSession: () => () => {} },
    "@/lib/providers/anime-mapping": {
      anilistToMal: async (id) => (id === ANILIST_ID ? MAL_ID : null),
      kitsuToMal: async (id) => (id === KITSU_ID ? MAL_ID : null),
    },
  });
  assert.equal(await mutations.resolveMalMediaId(`anilist:${ANILIST_ID}`), MAL_ID);
  assert.equal(await mutations.resolveMalMediaId(`kitsu:${KITSU_ID}`), MAL_ID);
  // A miss in the mapping is the answer; nothing else is asked.
  assert.equal(await mutations.resolveMalMediaId("anilist:1"), null);
  assert.equal(await mutations.resolveMalMediaId("kitsu:1"), null);
});

test("the AniList runtime prior goes through the shared client, anonymously", async () => {
  const priors = (anilistRequest) =>
    load("src/lib/subtitles/autosync/metadata-priors.ts", {
      "./confidence": { DEFAULT_PRIOR: 0.5 },
      "@/lib/safe-fetch": { safeFetch: () => assert.fail("no direct request") },
      "@/lib/anilist/client": { anilistRequest },
    });
  const ref = { kind: "episode", anilistId: ANILIST_ID, isAnime: true };
  const calls = [];
  const ok = priors(async (_query, variables, token, skipAuth) => {
    calls.push({ variables, token, skipAuth });
    return { Media: { duration: 24 } };
  });
  const facts = await ok.resolveRuntimeFacts(ref, ok.defaultProviders({}));
  assert.deepEqual(
    facts.map((f) => [f.source, f.runtimeSec]),
    [["anilist", 1440]],
  );
  assert.deepEqual(calls, [
    { variables: { id: ANILIST_ID, mal: null }, token: undefined, skipAuth: true },
  ]);
  // A refused request (the cooldown, a 429) means no prior, not a wrong one.
  const refused = priors(async () => {
    throw new Error("anonymous rate limit cooldown");
  });
  assert.deepEqual(await refused.resolveRuntimeFacts(ref, refused.defaultProviders({})), []);
});

test("Kitsu mappings on more than one page are read to the end", async () => {
  const h = harness({ kitsu: PAGED });
  assert.equal(await h.confirmed(), ANILIST_ID);
  assert.deepEqual(h.asked, ["arm", "anizip", "kitsu", "kitsu"]);
  const best = harness({ kitsu: PAGED });
  assert.equal(await best.mapping.kitsuToAnilist(KITSU_ID), ANILIST_ID);
});

test("an AniZip failure reports how long until AniZip is asked again", async () => {
  const clock = { now: 0 };
  const h = harness({ anizip: DOWN }, clock);
  await assert.rejects(h.confirmed(), (error) => error.retryAfterMs === 120_000);
  clock.now = 30_000;
  await assert.rejects(h.confirmed(), (error) => error.retryAfterMs === 90_000);
  await assert.rejects(
    h.anizip.aniZipByKitsu(KITSU_ID, false, undefined, true),
    (error) => error.retryAfterMs === 90_000,
  );
  assert.equal(h.asked.filter((s) => s === "anizip").length, 1, "the window answers for AniZip");
  clock.now = 120_000;
  await assert.rejects(h.confirmed());
  assert.equal(h.asked.filter((s) => s === "anizip").length, 2, "asked again once it is over");
});

test("a lookup that failed without such a window carries no wait", async () => {
  for (const service of ["arm", "kitsu"]) {
    const h = harness({ [service]: DOWN });
    await assert.rejects(h.confirmed(), (error) => error.retryAfterMs === undefined);
  }
});

test("AniZip's window is not waited out while a service without one was also unheard", async () => {
  // ARM and Kitsu remember no failure, so asking again soon may already answer.
  for (const service of ["arm", "kitsu"]) {
    const h = harness({ [service]: DOWN, anizip: DOWN });
    await assert.rejects(h.confirmed(), (error) => error.retryAfterMs === undefined, service);
  }
  const anidb = harness({ arm: DOWN, anizip: DOWN });
  await assert.rejects(
    anidb.mapping.anidbToAnilistConfirmed(ANIDB_ID),
    (error) => error.retryAfterMs === undefined,
  );
  const onlyAnizip = harness({ anizip: DOWN });
  await assert.rejects(
    onlyAnizip.mapping.anidbToAnilistConfirmed(ANIDB_ID),
    (error) => error.retryAfterMs === 120_000,
    "with AniZip the only one unheard, its window stands for an AniDB id too",
  );
});

test("a MyAnimeList id ARM knows is answered without asking AniZip or AniList", async () => {
  const h = harness({ arm: ANILIST_ID });
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), ANILIST_ID);
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), ANILIST_ID);
  assert.deepEqual(h.asked, ["arm"], "a repeated id is answered from the cache");
});

test("a MyAnimeList id only AniZip knows is answered without asking AniList", async () => {
  const h = harness({ anizip: ANILIST_ID });
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), ANILIST_ID);
  assert.deepEqual(h.asked, ["arm", "anizip"]);
});

test("with built-in metadata off, a MyAnimeList id is not asked of AniZip", async () => {
  const h = harness({ anizip: ANILIST_ID, anilist: ANILIST_ID, addonOnly: true });
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), ANILIST_ID);
  assert.deepEqual(h.asked, ["arm", "anilist"]);
});

test("AniList is asked for a MyAnimeList id only when ARM and AniZip know none, and its id is kept", async () => {
  const clock = { now: 0 };
  const h = harness({ anilist: ANILIST_ID }, clock);
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), ANILIST_ID);
  assert.deepEqual(h.asked, ["arm", "anizip", "anilist"]);
  clock.now = 29 * 24 * HOUR;
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), ANILIST_ID);
  assert.equal(h.asked.filter((s) => s === "anilist").length, 1, "a found id is kept for 30 days");
});

test("AniList's 'Not Found.' for a MyAnimeList id is kept for six hours", async () => {
  const clock = { now: 0 };
  const h = harness({ anilist: null }, clock);
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), null);
  clock.now = 5 * HOUR;
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), null);
  assert.deepEqual(h.asked, ["arm", "anizip", "anilist"], "nothing is asked again within 6 hours");
  clock.now = 7 * HOUR;
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), null);
  assert.equal(h.asked.filter((s) => s === "anilist").length, 2);
});

test("a MyAnimeList id lookup that reached AniList and failed rejects and is not kept", async () => {
  const h = harness({ anilist: DOWN });
  await assert.rejects(h.mapping.malToAnilistConfirmed(MAL_ID), /network unavailable/);
  await assert.rejects(h.mapping.malToAnilistConfirmed(MAL_ID), /network unavailable/);
  assert.equal(h.asked.filter((s) => s === "anilist").length, 2);
  const limited = harness({ anilist: LIMITED });
  await assert.rejects(
    limited.mapping.malToAnilistConfirmed(MAL_ID),
    (error) => error.status === 429 && error.retryAfterMs === 40_000,
  );
});

test("ARM and AniZip failing for a MyAnimeList id still leave AniList's answer", async () => {
  const h = harness({ arm: DOWN, anizip: DOWN, anilist: ANILIST_ID });
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), ANILIST_ID);
});

test("AniList's kept answer for a MyAnimeList id is used before ARM or AniZip are asked again", async () => {
  const clock = { now: 0 };
  const h = harness({ arm: DOWN, anizip: DOWN, anilist: ANILIST_ID }, clock);
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), ANILIST_ID);
  clock.now = 3 * 60 * 1000;
  assert.equal(await h.mapping.malToAnilistConfirmed(MAL_ID), ANILIST_ID);
  assert.deepEqual(h.asked, ["arm", "anizip", "anilist"], "nothing is asked again");
  const missing = harness({ anilist: null }, clock);
  clock.now = 0;
  assert.equal(await missing.mapping.malToAnilistConfirmed(MAL_ID), null);
  clock.now = HOUR;
  assert.equal(await missing.mapping.malToAnilistConfirmed(MAL_ID), null);
  assert.deepEqual(missing.asked, ["arm", "anizip", "anilist"], "a kept 'Not Found.' too");
});

test("two lookups of one MyAnimeList id at once send one AniList request", async () => {
  const h = harness({ anilist: ANILIST_ID });
  assert.deepEqual(
    await Promise.all([
      h.mapping.malToAnilistConfirmed(MAL_ID),
      h.mapping.malToAnilistConfirmed(MAL_ID),
    ]),
    [ANILIST_ID, ANILIST_ID],
  );
  assert.equal(h.asked.filter((s) => s === "anilist").length, 1);
});

test("an AniDB id is mapped through ARM, then AniZip", async () => {
  const viaArm = harness({ arm: ANILIST_ID });
  assert.equal(await viaArm.mapping.anidbToAnilistConfirmed(ANIDB_ID), ANILIST_ID);
  assert.deepEqual(viaArm.asked, ["arm"]);
  const viaAnizip = harness({ anizip: ANILIST_ID });
  assert.equal(await viaAnizip.mapping.anidbToAnilistConfirmed(ANIDB_ID), ANILIST_ID);
  assert.deepEqual(viaAnizip.asked, ["arm", "anizip"]);
});

test("the best-effort AniDB lookup answers through ARM, then AniZip, and null on a failure", async () => {
  const viaArm = harness({ arm: ANILIST_ID });
  assert.equal(await viaArm.mapping.anidbToAnilist(ANIDB_ID), ANILIST_ID);
  assert.deepEqual(viaArm.asked, ["arm"]);
  const viaAnizip = harness({ anizip: ANILIST_ID });
  assert.equal(await viaAnizip.mapping.anidbToAnilist(ANIDB_ID), ANILIST_ID);
  assert.deepEqual(viaAnizip.asked, ["arm", "anizip"]);
  const down = harness({ arm: DOWN, anizip: DOWN });
  assert.equal(await down.mapping.anidbToAnilist(ANIDB_ID), null);
  const metadataOff = harness({ anizip: ANILIST_ID, addonOnly: true });
  assert.equal(await metadataOff.mapping.anidbToAnilist(ANIDB_ID), null);
  assert.deepEqual(metadataOff.asked, ["arm"], "with built-in metadata off AniZip is not asked");
});

test("an AniDB id is a confirmed miss only when ARM and AniZip both answered", async () => {
  const none = harness({});
  assert.equal(await none.mapping.anidbToAnilistConfirmed(ANIDB_ID), null);
  for (const failure of [DOWN, HTTP_500]) {
    const armDown = harness({ arm: failure });
    await assert.rejects(armDown.mapping.anidbToAnilistConfirmed(ANIDB_ID), /unavailable/);
  }
  const anizipDown = harness({ anizip: DOWN });
  await assert.rejects(
    anizipDown.mapping.anidbToAnilistConfirmed(ANIDB_ID),
    (error) => error.retryAfterMs === 120_000,
  );
});
