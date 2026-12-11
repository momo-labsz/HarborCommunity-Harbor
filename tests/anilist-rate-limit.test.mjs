import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

function load(file, dependencies, globals = {}) {
  const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    AbortController,
    AbortSignal: { timeout: () => ({}) },
    ...globals,
    require: (name) => {
      if (name === "@/lib/metadata-policy" || name === "./metadata-policy")
        return { addonOnlyMetadata: () => false };
      assert.ok(name in dependencies, "unmocked dependency " + name);
      return dependencies[name];
    },
  });
  return module.exports;
}

const errors = load("src/lib/anilist/errors.ts", {});

function jsonResponse(data, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    text: async () => JSON.stringify(data),
    json: async () => data,
  };
}

function limited(retryAfter) {
  return {
    status: 429,
    ok: false,
    headers: {
      get: (name) => (name.toLowerCase() === "retry-after" ? retryAfter : null),
    },
    text: async () => "rate limited",
    json: async () => ({}),
  };
}

function clientFixture({ token = null, responses, now, clock, manualTimers = false }) {
  // A test may sign in with another token by changing this.
  const session = { token };
  const calls = [];
  const waits = [];
  const timers = new Map();
  let nextTimer = 1;
  const client = load(
    "src/lib/anilist/client.ts",
    {
      "./config": { ANILIST_GRAPHQL_URL: "https://anilist.invalid" },
      "./session": {
        getSession: () => (session.token ? { accessToken: session.token } : null),
      },
      "@/lib/safe-fetch": {
        safeFetch: async (_url, init) => {
          const response = responses.shift();
          calls.push(JSON.parse(init.body).query);
          return response;
        },
      },
      "./errors": errors,
    },
    {
      // The waits in the client must not hold a test. With a clock, a wait moves it on.
      setTimeout: (fn, ms) => {
        waits.push(ms);
        const id = nextTimer++;
        if (manualTimers) {
          timers.set(id, { fn, ms });
          return id;
        }
        if (clock) clock.now += ms;
        fn();
        return id;
      },
      clearTimeout: (id) => timers.delete(id),
      AbortSignal: { timeout: () => ({}), any: (signals) => signals[1] },
      // A test that reads the cooldown's remaining time supplies its own clock.
      ...(now ? { Date: { now } } : {}),
      ...(clock ? { Date: { now: () => clock.now } } : {}),
    },
  );
  /** Runs the oldest waiting timer, moving the clock on by its delay. */
  const fireTimer = () => {
    const [id, timer] = timers.entries().next().value;
    timers.delete(id);
    if (clock) clock.now += timer.ms;
    timer.fn();
  };
  return { client, calls, waits, session, pendingTimers: () => timers.size, fireTimer };
}

test("an anonymous 429 opens a cooldown and never retries", async () => {
  const { client, calls } = clientFixture({
    responses: [limited("60"), jsonResponse({ data: { ok: true } })],
  });
  await assert.rejects(client.anilistRequest("query"), (error) => error.status === 429);
  assert.equal(calls.length, 1);
  await assert.rejects(client.anilistRequest("query"), /anonymous rate limit cooldown/);
  assert.equal(calls.length, 1);
});

test("skipAuth uses the anonymous cooldown even when a session token exists", async () => {
  const { client, calls } = clientFixture({
    token: "session-token",
    responses: [limited("60"), jsonResponse({ data: { ok: true } })],
  });
  await assert.rejects(
    client.anilistRequest("query", {}, undefined, true),
    (error) => error.status === 429,
  );
  await assert.rejects(
    client.anilistRequest("query", {}, undefined, true),
    /anonymous rate limit cooldown/,
  );
  assert.equal(calls.length, 1);
});

test("an authenticated 429 gets one bounded retry", async () => {
  const { client, calls } = clientFixture({
    token: "session-token",
    responses: [limited("0"), jsonResponse({ data: { ok: true } })],
  });
  assert.deepEqual(await client.anilistRequest("query"), { ok: true });
  assert.equal(calls.length, 2);
});

test("a second authenticated 429 is returned instead of retried forever", async () => {
  const { client, calls } = clientFixture({
    token: "session-token",
    responses: [limited("0"), limited("0"), jsonResponse({ data: { ok: true } })],
  });
  await assert.rejects(client.anilistRequest("query"), (error) => error.status === 429);
  assert.equal(calls.length, 2);
});

test("a rate limited authenticated request reports how long AniList asked to wait", async () => {
  const { client } = clientFixture({
    token: "session-token",
    responses: [limited("60"), limited("40")],
  });
  await assert.rejects(
    client.anilistRequest("query"),
    (error) => error.status === 429 && error.retryAfterMs === 40_000,
  );
});

test("a rate limit without a Retry-After header falls back to AniList's one minute block", async () => {
  const { client } = clientFixture({
    token: "session-token",
    responses: [limited(null), limited(null)],
  });
  await assert.rejects(client.anilistRequest("query"), (error) => error.retryAfterMs === 60_000);
});

test("an anonymous rate limit reports the wait, also while the cooldown answers for it", async () => {
  let clock = 1_000_000;
  const { client, calls } = clientFixture({
    responses: [limited("30"), jsonResponse({ data: { ok: true } })],
    now: () => clock,
  });
  await assert.rejects(client.anilistRequest("query"), (error) => error.retryAfterMs === 30_000);
  clock += 10_000;
  await assert.rejects(client.anilistRequest("query"), (error) => error.retryAfterMs === 20_000);
  assert.equal(calls.length, 1);
  clock += 20_000;
  assert.deepEqual(await client.anilistRequest("query"), { ok: true });
});

test("the anonymous cooldown does not hold back a signed in request", async () => {
  const { client, calls } = clientFixture({
    token: "session-token",
    responses: [limited("60"), jsonResponse({ data: { ok: true } })],
  });
  await assert.rejects(client.anilistRequest("query", {}, undefined, true));
  assert.deepEqual(await client.anilistRequest("query"), { ok: true });
  assert.equal(calls.length, 2);
});

test("errors other than a rate limit carry no wait", async () => {
  const { client } = clientFixture({ token: "session-token", responses: [jsonResponse({}, 500)] });
  await assert.rejects(
    client.anilistRequest("query"),
    (error) => error.status === 500 && error.retryAfterMs === undefined,
  );
});

test("AniList's answer for an anime it does not have is recognised as not found", async () => {
  const { client } = clientFixture({
    token: "session-token",
    responses: [
      jsonResponse(
        { errors: [{ message: "Not Found.", status: 404 }], data: { Media: null } },
        404,
      ),
      jsonResponse({ errors: [{ message: "Not Found.", status: 404 }], data: { Media: null } }),
      { status: 404, ok: false, headers: { get: () => null }, text: async () => "<html></html>" },
    ],
  });
  await assert.rejects(client.anilistRequest("query"), (error) => error.isNotFound === true);
  await assert.rejects(client.anilistRequest("query"), (error) => error.isNotFound === true);
  await assert.rejects(
    client.anilistRequest("query"),
    (error) => error.status === 404 && error.isNotFound === false,
  );
});

const cache = {
  lruSet: (map, key, value, max) => {
    map.set(key, value);
    while (map.size > max) map.delete(map.keys().next().value);
  },
};

function mediaDetailsFixture(anilistRequest) {
  return load("src/lib/anilist/media-details.ts", {
    "./client": { anilistRequest },
    "@/lib/providers/anime-mapping": { kitsuToAnilist: async () => null },
    "@/lib/cache": cache,
    "@/lib/maintenance": { registerEvictable: () => {} },
  });
}

test("a failed media-details request is retried instead of cached", async () => {
  let calls = 0;
  const details = mediaDetailsFixture(async () => {
    calls += 1;
    if (calls === 1) throw new Error("429");
    return { Media: { id: 7, title: { native: null, romaji: "Test", english: "Test" } } };
  });
  assert.equal(await details.fetchAnilistMediaDetails(7), null);
  const result = await details.fetchAnilistMediaDetails(7);
  assert.equal(result?.anilistId, 7);
  assert.equal(calls, 2);
});

test("a genuine missing media entry is still negatively cached", async () => {
  let calls = 0;
  const details = mediaDetailsFixture(async () => {
    calls += 1;
    return { Media: null };
  });
  assert.equal(await details.fetchAnilistMediaDetails(9), null);
  assert.equal(await details.fetchAnilistMediaDetails(9), null);
  assert.equal(calls, 1);
});

const READ = "query ($id: Int) { Media(id: $id) { id } }";
const WRITE = "mutation ($mediaId: Int) { SaveMediaListEntry(mediaId: $mediaId) { id } }";
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A signed-in client whose first request met a block that the short retry did not outlast. */
async function blockedClient(responses, { manualTimers = false } = {}) {
  const clock = { now: 1_000_000 };
  const fixture = clientFixture({
    token: "session-token",
    responses: [limited("40"), limited("40"), ...responses],
    clock,
    manualTimers,
  });
  const first = fixture.client.anilistRequest(READ);
  if (manualTimers) {
    await tick();
    fixture.fireTimer();
  }
  await assert.rejects(first, (error) => error.status === 429);
  return { ...fixture, clock };
}

test("a signed-in block that outlasts the short retry holds back signed-in reads until it ends", async () => {
  const h = await blockedClient([jsonResponse({ data: { ok: true } })]);
  assert.equal(h.calls.length, 2);
  h.clock.now += 10_000;
  await assert.rejects(
    h.client.anilistRequest(READ),
    (error) => error.status === 429 && error.retryAfterMs === 30_000,
  );
  assert.equal(h.calls.length, 2, "a read during the block sends nothing");
  h.clock.now += 30_000;
  assert.deepEqual(await h.client.anilistRequest(READ), { ok: true });
  assert.equal(h.calls.length, 3);
});

test("a signed-in write during the block waits it out and then goes out", async () => {
  const h = await blockedClient([jsonResponse({ data: { SaveMediaListEntry: { id: 9 } } })]);
  h.clock.now += 10_000;
  const waitsBefore = h.waits.length;
  assert.deepEqual(await h.client.anilistRequest(WRITE, { mediaId: 7 }), {
    SaveMediaListEntry: { id: 9 },
  });
  assert.deepEqual(h.waits.slice(waitsBefore), [30_000], "it waits exactly the time left");
  assert.deepEqual(h.calls.slice(2), [WRITE]);
});

test("waitOutAnilistCooldown returns at once without a block and waits out a block", async () => {
  const idle = clientFixture({ token: "session-token", responses: [], clock: { now: 0 } });
  await idle.client.waitOutAnilistCooldown();
  assert.deepEqual(idle.waits, []);

  const h = await blockedClient([]);
  h.clock.now += 25_000;
  const waitsBefore = h.waits.length;
  await h.client.waitOutAnilistCooldown();
  assert.deepEqual(h.waits.slice(waitsBefore), [15_000]);
  assert.equal(h.calls.length, 2, "waiting sends nothing");
});

test("the signed-in block does not hold back anonymous requests", async () => {
  const h = await blockedClient([jsonResponse({ data: { ok: true } })]);
  assert.deepEqual(await h.client.anilistRequest(READ, {}, undefined, true), { ok: true });
  assert.equal(h.calls.length, 3);
});

test("the block holds only the token AniList blocked, not a new sign-in's", async () => {
  const h = await blockedClient([
    jsonResponse({ data: { Viewer: { id: 1 } } }),
    jsonResponse({ data: { SaveMediaListEntry: { id: 8 } } }),
    jsonResponse({ data: { SaveMediaListEntry: { id: 9 } } }),
  ]);
  const waitsBefore = h.waits.length;
  // A new sign-in reads its viewer with the new token before the session holds it.
  assert.deepEqual(await h.client.anilistRequest(READ, {}, "new-token"), { Viewer: { id: 1 } });
  assert.deepEqual(await h.client.anilistRequest(WRITE, { mediaId: 7 }, "new-token"), {
    SaveMediaListEntry: { id: 8 },
  });
  h.session.token = "new-token";
  await h.client.waitOutAnilistCooldown();
  assert.deepEqual(await h.client.anilistRequest(WRITE, { mediaId: 7 }), {
    SaveMediaListEntry: { id: 9 },
  });
  assert.deepEqual(h.waits.slice(waitsBefore), [], "nothing waits for the old token's block");
  assert.deepEqual(h.calls.slice(2), [READ, WRITE, WRITE]);
  await assert.rejects(
    h.client.anilistRequest(READ, {}, "session-token"),
    /signed-in rate limit cooldown/,
    "the blocked token itself is still held",
  );
  assert.equal(h.calls.length, 5);
});

test("a block on a second token leaves the first token's block in place", async () => {
  const h = await blockedClient([limited("60"), limited("60")]);
  // Another account's token meets its own block.
  await assert.rejects(h.client.anilistRequest(READ, {}, "other-token"), (e) => e.status === 429);
  h.clock.now += 10_000;
  await assert.rejects(
    h.client.anilistRequest(READ),
    /signed-in rate limit cooldown/,
    "the first token is still held",
  );
  await assert.rejects(h.client.anilistRequest(READ, {}, "other-token"), /cooldown/);
  assert.equal(h.calls.length, 4, "neither held read is sent");
});

test("a signed-in 429 that the short retry absorbs opens no block", async () => {
  const clock = { now: 1_000_000 };
  const { client, calls } = clientFixture({
    token: "session-token",
    responses: [limited("3"), jsonResponse({ data: { ok: 1 } }), jsonResponse({ data: { ok: 2 } })],
    clock,
  });
  assert.deepEqual(await client.anilistRequest(READ), { ok: 1 });
  assert.deepEqual(await client.anilistRequest(READ), { ok: 2 });
  assert.equal(calls.length, 3);
});

test("an aborted caller stops waiting for the short retry", async () => {
  const { client, calls, pendingTimers } = clientFixture({
    token: "session-token",
    responses: [limited("5"), jsonResponse({ data: { ok: true } })],
    manualTimers: true,
  });
  const controller = new AbortController();
  const request = client.anilistRequest(READ, {}, undefined, false, controller.signal);
  await tick();
  assert.equal(pendingTimers(), 1, "the request is waiting for its retry");
  controller.abort();
  await assert.rejects(request, (error) => error.name === "AbortError");
  assert.equal(pendingTimers(), 0);
  assert.equal(calls.length, 1, "no retry is sent for an aborted caller");
});

test("an aborted write stops waiting out the block", async () => {
  const h = await blockedClient([jsonResponse({ data: { ok: true } })], { manualTimers: true });
  const controller = new AbortController();
  const write = h.client.anilistRequest(WRITE, {}, undefined, false, controller.signal);
  await tick();
  assert.equal(h.pendingTimers(), 1, "the write is waiting out the block");
  controller.abort();
  await assert.rejects(write, (error) => error.name === "AbortError");
  assert.equal(h.pendingTimers(), 0);
  assert.equal(h.calls.length, 2, "nothing is sent for an aborted write");
});

test("a shorter block met later does not cut a longer one short", async () => {
  const clock = { now: 1_000_000 };
  const { client, calls, fireTimer } = clientFixture({
    token: "session-token",
    // Two reads on their short retry: the first then meets a 60 second block, the second a 20 second one.
    responses: [limited("60"), limited("20"), limited("60"), limited("20")],
    clock,
    manualTimers: true,
  });
  const first = client.anilistRequest(READ);
  const second = client.anilistRequest(READ);
  await tick();
  fireTimer();
  await assert.rejects(first, (error) => error.retryAfterMs === 60_000);
  fireTimer();
  await assert.rejects(second, (error) => error.retryAfterMs === 20_000);
  clock.now += 30_000;
  await assert.rejects(
    client.anilistRequest(READ),
    (error) => error.status === 429 && error.retryAfterMs === 25_000,
  );
  assert.equal(calls.length, 4, "a read inside the longer block sends nothing");
});

test("a block that grows while a write waits is waited out to its new end", async () => {
  const clock = { now: 1_000_000 };
  const { client, calls, pendingTimers, fireTimer } = clientFixture({
    token: "session-token",
    // Two reads already on their short retry when the block begins.
    responses: [
      limited("40"),
      limited("60"),
      limited("40"),
      limited("60"),
      jsonResponse({ data: { ok: true } }),
    ],
    clock,
    manualTimers: true,
  });
  const first = client.anilistRequest(READ);
  const second = client.anilistRequest(READ);
  await tick();
  fireTimer();
  await assert.rejects(first, (error) => error.status === 429);
  const write = client.anilistRequest(WRITE);
  await tick();
  fireTimer();
  await assert.rejects(second, (error) => error.status === 429 && error.retryAfterMs === 60_000);
  fireTimer();
  await tick();
  assert.equal(calls.length, 4, "the write is still held back");
  assert.equal(pendingTimers(), 1);
  fireTimer();
  assert.deepEqual(await write, { ok: true });
  assert.equal(clock.now, 1_070_000, "sent when the longer block ended");
});
