import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

function load(file, dependencies, globals = {}) {
  const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name) => {
      assert.ok(name in dependencies, "unmocked dependency " + name);
      return dependencies[name];
    },
    ...globals,
  });
  return module.exports;
}

const { AnilistApiError } = load("src/lib/anilist/errors.ts", {});

// The modules under test run in their own vm realm, so a failure is marked
// explicitly instead of being recognised with `instanceof Error`.
const fails = (error) => ({ fails: error });
function answer(value) {
  if (value && typeof value === "object" && "fails" in value) throw value.fails;
  return value ?? null;
}

const HOUR = 60 * 60 * 1000;

/**
 * A persisted mapping store kept in `saved`, which outlives one fixture the way
 * the identity database outlives an app start. `hydrated` holds `ready` back.
 */
function storeModule(saved, hydrated = Promise.resolve()) {
  return {
    mappingStore: (storageKey) => {
      const keyOf = (key) => storageKey + "|" + key;
      const memory = new Map();
      const ready = hydrated.then(() => {
        for (const [key, value] of saved) {
          if (key.startsWith(storageKey + "|") && !memory.has(key)) memory.set(key, value);
        }
      });
      return {
        ready,
        get: (key) => memory.get(keyOf(key)),
        set: (key, value) => {
          memory.set(keyOf(key), value);
          saved.set(keyOf(key), value);
        },
      };
    },
  };
}

/**
 * `kitsu`, `mal` and `anidb` answer the strict lookups of the mapping module,
 * which reject when a mapping service could not be asked.
 */
function syncFixture({
  kitsu,
  mal,
  anidb,
  anidbBestEffort,
  saved = new Map(),
  hydrated,
  clock = { now: 0 },
} = {}) {
  const calls = [];
  const lookup = (kind, value) => async (id) => {
    calls.push(kind + ":" + id);
    return answer(value);
  };
  const sync = load(
    "src/lib/anilist/sync.ts",
    {
      "@/lib/active-profile-id": { activeProfileId: () => "profile" },
      "@/lib/tracker-write-queue": { createTrackerWriteQueue: () => ({}) },
      "@/lib/providers/mapping-store": storeModule(saved, hydrated),
      "@/lib/providers/anime-mapping": {
        kitsuToAnilist: async () => assert.fail("the best-effort Kitsu lookup must not be used"),
        kitsuToAnilistConfirmed: lookup("kitsu", kitsu),
        malToAnilistConfirmed: lookup("mal", mal),
        anidbToAnilistConfirmed: lookup("anidb", anidb),
        anidbToAnilist: lookup("anidb-best-effort", anidbBestEffort),
      },
      "./client": {
        AnilistApiError,
        anilistRequest: async () => assert.fail("resolving an id sends no AniList request here"),
        waitOutAnilistCooldown: async () => {},
      },
      "./session": { isAuthenticated: () => true, getSession: () => null },
    },
    { Date: { now: () => clock.now } },
  );
  return { sync, calls, saved, clock };
}

test("a Kitsu id resolves through the mapping services", async () => {
  const { sync, calls } = syncFixture({ kitsu: 21450 });
  assert.equal(await sync.resolveAnilistMediaIdStrict("kitsu:11459"), 21450);
  assert.deepEqual(calls, ["kitsu:11459"]);
});

test("a Kitsu id no mapping service knows is a confirmed absence", async () => {
  const { sync } = syncFixture({ kitsu: null });
  assert.equal(await sync.resolveAnilistMediaIdStrict("kitsu:11459"), null);
});

test("an unreachable mapping service rejects instead of answering 'no AniList entry'", async () => {
  const { sync } = syncFixture({ kitsu: fails(new Error("anime mapping unavailable")) });
  await assert.rejects(sync.resolveAnilistMediaIdStrict("kitsu:11459"), /mapping unavailable/);
});

test("a MyAnimeList id resolves through the mapping chain", async () => {
  const { sync, calls } = syncFixture({ mal: 21450 });
  assert.equal(await sync.resolveAnilistMediaIdStrict("mal:31240"), 21450);
  assert.deepEqual(calls, ["mal:31240"]);
});

test("a MyAnimeList id nothing maps is a confirmed absence", async () => {
  const { sync } = syncFixture({ mal: null });
  assert.equal(await sync.resolveAnilistMediaIdStrict("mal:31240"), null);
});

test("a MyAnimeList id lookup that could not be completed rejects and keeps its wait", async () => {
  const limited = syncFixture({ mal: fails(new AnilistApiError(429, "limited", 40_000)) });
  await assert.rejects(
    limited.sync.resolveAnilistMediaIdStrict("mal:31240"),
    (error) => error.status === 429 && error.retryAfterMs === 40_000,
  );
  const down = syncFixture({ mal: fails(new Error("network unavailable")) });
  await assert.rejects(down.sync.resolveAnilistMediaIdStrict("mal:31240"), /network unavailable/);
});

test("an AniDB id resolves through the mapping services", async () => {
  const { sync, calls } = syncFixture({ anidb: 21450 });
  assert.equal(await sync.resolveAnilistMediaIdStrict("anidb:11123"), 21450);
  assert.deepEqual(calls, ["anidb:11123"]);
  const none = syncFixture({ anidb: null });
  assert.equal(await none.sync.resolveAnilistMediaIdStrict("anidb:11123"), null);
  const down = syncFixture({ anidb: fails(new Error("anime mapping unavailable")) });
  await assert.rejects(down.sync.resolveAnilistMediaIdStrict("anidb:11123"), /unavailable/);
});

test("ids that need no lookup or cannot be mapped answer without a request", async () => {
  const { sync, calls } = syncFixture();
  assert.equal(await sync.resolveAnilistMediaIdStrict("anilist:21450"), 21450);
  assert.equal(await sync.resolveAnilistMediaIdStrict("tt0388629"), null);
  assert.equal(await sync.resolveAnilistMediaIdStrict("kitsu:abc"), null);
  assert.equal(await sync.resolveAnilistMediaIdStrict("mal:abc"), null);
  assert.equal(await sync.resolveAnilistMediaIdStrict("anidb:abc"), null);
  assert.deepEqual(calls, []);
});

test("the best-effort resolver maps a MyAnimeList id the same way and answers null on a failure", async () => {
  const found = syncFixture({ mal: 21450 });
  assert.equal(await found.sync.resolveAnilistMediaId("mal:31240"), 21450);
  assert.deepEqual(found.calls, ["mal:31240"]);
  const limited = syncFixture({ mal: fails(new AnilistApiError(429, "limited", 40_000)) });
  assert.equal(await limited.sync.resolveAnilistMediaId("mal:31240"), null);
});

test("the best-effort resolver maps an AniDB id through the best-effort AniDB lookup", async () => {
  const { sync, calls } = syncFixture({ anidbBestEffort: 21450 });
  assert.equal(await sync.resolveAnilistMediaId("anidb:11123"), 21450);
  assert.deepEqual(calls, ["anidb-best-effort:11123"]);
  assert.equal(await sync.resolveAnilistMediaId("anidb:abc"), null);
  assert.deepEqual(calls, ["anidb-best-effort:11123"], "a malformed id asks nothing");
});

test("a confirmed 'no AniList id' is known at once for six hours, also after a restart once the kept answers are read", async () => {
  const first = syncFixture({ kitsu: null });
  assert.equal(first.sync.knownWithoutAnilistId("kitsu:11459"), false);
  assert.equal(await first.sync.resolveAnilistMediaIdStrict("kitsu:11459"), null);
  assert.equal(first.sync.knownWithoutAnilistId("kitsu:11459"), true);
  assert.equal(first.sync.knownWithoutAnilistId("kitsu:42"), false);

  const restarted = syncFixture({ kitsu: 21450, saved: first.saved, clock: first.clock });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(restarted.sync.knownWithoutAnilistId("kitsu:11459"), true);
  assert.equal(await restarted.sync.resolveAnilistMediaIdStrict("kitsu:11459"), null);
  assert.deepEqual(restarted.calls, [], "the kept answer is not asked again");

  restarted.clock.now += 6 * HOUR - 1;
  assert.equal(restarted.sync.knownWithoutAnilistId("kitsu:11459"), true);
  restarted.clock.now += 1;
  assert.equal(restarted.sync.knownWithoutAnilistId("kitsu:11459"), false);
  assert.equal(await restarted.sync.resolveAnilistMediaIdStrict("kitsu:11459"), 21450);
  assert.deepEqual(restarted.calls, ["kitsu:11459"]);
  assert.equal(restarted.sync.knownWithoutAnilistId("kitsu:11459"), false);
});

test("each kind of id that needs a lookup keeps its own 'no AniList id'", async () => {
  const h = syncFixture({ kitsu: null, mal: null, anidb: null });
  for (const id of ["kitsu:1", "mal:2", "anidb:3"]) {
    await h.sync.resolveAnilistMediaIdStrict(id);
    assert.equal(h.sync.knownWithoutAnilistId(id), true, id);
  }
  assert.equal(h.sync.knownWithoutAnilistId("mal:1"), false);
});

test("a lookup that failed, or found an id, is not kept as 'no AniList id'", async () => {
  const down = syncFixture({ kitsu: fails(new Error("anime mapping unavailable")) });
  await assert.rejects(down.sync.resolveAnilistMediaIdStrict("kitsu:11459"));
  assert.equal(down.sync.knownWithoutAnilistId("kitsu:11459"), false);
  const found = syncFixture({ mal: 21450 });
  await found.sync.resolveAnilistMediaIdStrict("mal:31240");
  assert.equal(found.sync.knownWithoutAnilistId("mal:31240"), false);
});

test("ids answered without a lookup are not kept as 'no AniList id'", async () => {
  const h = syncFixture();
  for (const id of ["tt0388629", "kitsu:abc", "anilist:abc"]) {
    assert.equal(await h.sync.resolveAnilistMediaIdStrict(id), null);
    assert.equal(h.sync.knownWithoutAnilistId(id), false, id);
  }
  assert.equal(h.saved.size, 0);
});

test("the strict resolver reads the kept answers before it decides to look up", async () => {
  const saved = new Map();
  let hydrate;
  const hydrated = new Promise((resolve) => (hydrate = resolve));
  const h = syncFixture({ kitsu: 21450, saved, hydrated });
  const pending = h.sync.resolveAnilistMediaIdStrict("kitsu:11459");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.calls, [], "nothing is asked before the kept answers are read");
  saved.set("harbor.anilist-no-id.v1|kitsu:11459", 0);
  hydrate();
  assert.equal(await pending, null);
  assert.deepEqual(h.calls, []);
});
