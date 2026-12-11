// A signed-in AniList block makes reads fail fast (client.ts). The progress
// sync reads the entry before it writes, so a queued write must wait the block
// out first or it would fail at that read.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { createTrackerWriteQueue } from "../src/lib/tracker-write-queue.ts";
import "./_localstorage-stub.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  const session = { userName: "a" };
  const requests = [];
  const block = { waiting: 0, release: null };
  const cooldown = () => {
    block.waiting += 1;
    return new Promise((resolve) => (block.release = resolve));
  };
  const request = async (query, variables) => {
    requests.push(query.startsWith("mutation") ? "write" : "read");
    if (query.startsWith("mutation")) {
      return {
        SaveMediaListEntry: { id: 1, progress: variables.progress ?? 0, status: "CURRENT" },
      };
    }
    return {
      Media: {
        id: 99,
        episodes: 12,
        status: "RELEASING",
        mediaListEntry: null,
        relations: { edges: [] },
      },
    };
  };
  const code = ts.transpileModule(readFileSync("src/lib/anilist/sync.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const deps = {
    "@/lib/tracker-write-queue": { createTrackerWriteQueue },
    "@/lib/active-profile-id": { activeProfileId: () => "a" },
    "@/lib/providers/mapping-store": {
      mappingStore: () => ({ ready: Promise.resolve(), get: () => undefined, set: () => {} }),
    },
    "@/lib/providers/anime-mapping": { kitsuToAnilist: async () => 99 },
    "./client": {
      anilistRequest: request,
      AnilistApiError: class extends Error {},
      waitOutAnilistCooldown: cooldown,
    },
    "./session": { isAuthenticated: () => true, getSession: () => session },
  };
  new Function("require", "exports", code)((id) => {
    assert.ok(id in deps, `unexpected import ${id}`);
    return deps[id];
  }, exports);
  return { sync: exports, requests, block };
}

test("a progress sync queued during a signed-in block reads and writes only after it", async () => {
  const h = harness();
  const done = h.sync.syncAnimeProgress("kitsu:11459", 3, "JoJo");
  await tick();
  assert.equal(h.block.waiting, 1);
  assert.deepEqual(h.requests, [], "nothing is sent while the block lasts");
  h.block.release();
  await done;
  assert.deepEqual(h.requests, ["read", "write"]);
});

test("marking a title as watching waits out the block the same way", async () => {
  const h = harness();
  const done = h.sync.markAnimeWatching("anilist:99", "JoJo");
  await tick();
  assert.deepEqual(h.requests, []);
  h.block.release();
  await done;
  assert.deepEqual(h.requests, ["read", "write"]);
});

test("a rewind waits out the block the same way", async () => {
  const h = harness();
  const done = h.sync.rewindAnimeProgress("anilist:99", 0);
  await tick();
  assert.equal(h.block.waiting, 1);
  assert.deepEqual(h.requests, []);
  h.block.release();
  await done;
  assert.deepEqual(h.requests, ["read"], "an entry not on the list has nothing to rewind");
});
