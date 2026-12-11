// @ts-expect-error Node test types are outside the browser tsconfig.
import assert from "node:assert/strict";
// @ts-expect-error Node test types are outside the browser tsconfig.
import { readFileSync } from "node:fs";
// @ts-expect-error Node test types are outside the browser tsconfig.
import test from "node:test";
import ts from "typescript";

class KitsuUnavailableError extends Error {}

function load(options: { request: () => Promise<unknown>; strictRequest: () => Promise<unknown> }) {
  const source = readFileSync(
    new URL("../src/lib/providers/kitsu-mapping.ts", import.meta.url),
    "utf8",
  );
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, any> = {};
  new Function("require", "exports", code)((id: string) => {
    if (id === "./kitsu")
      return {
        KitsuUnavailableError,
        kitsuMappingRequest: () => options.request(),
        kitsuMappingRequestStrict: () => options.strictRequest(),
      };
    assert.fail(`Unexpected import: ${id}`);
  }, exports);
  return exports as {
    kitsuExternalIds: (
      id: number,
      maxAge?: number,
      strict?: boolean,
    ) => Promise<{ anilist?: number; mal?: number } | null>;
  };
}

const doc = {
  data: [
    {
      type: "mappings",
      attributes: { externalSite: "anilist/anime", externalId: "5" },
      relationships: { item: { data: { type: "anime", id: "1" } } },
    },
  ],
  links: { next: null },
  meta: { count: 1 },
};

test("strict Kitsu mapping surfaces an outage instead of a missing mapping", async () => {
  const api = load({
    request: async () => null,
    strictRequest: async () => {
      throw new Error("kitsu unavailable");
    },
  });
  await assert.rejects(api.kitsuExternalIds(1, undefined, true), /unavailable/);
  // Ordinary callers keep the null they already handle.
  assert.equal(await api.kitsuExternalIds(1), null);
});

test("strict Kitsu mapping still treats a 404 as a confirmed absence", async () => {
  const api = load({ request: async () => null, strictRequest: async () => null });
  assert.equal(await api.kitsuExternalIds(2, undefined, true), null);
});

test("strict Kitsu mapping parses a complete answer", async () => {
  const api = load({ request: async () => doc, strictRequest: async () => doc });
  assert.deepEqual(await api.kitsuExternalIds(1, undefined, true), { anilist: 5 });
});

test("a later mappings page that is gone leaves the answer unread, not empty", async () => {
  const first = {
    data: [
      {
        type: "mappings",
        attributes: { externalSite: "myanimelist/anime", externalId: "7" },
        relationships: { item: { data: { type: "anime", id: "1" } } },
      },
    ],
    links: { next: "https://kitsu.io/api/edge/anime/1/mappings?page%5Boffset%5D=1" },
    meta: { count: 2 },
  };
  const pages = () => {
    let asked = 0;
    return async () => (asked++ === 0 ? first : null);
  };
  const api = load({ request: pages(), strictRequest: pages() });
  await assert.rejects(api.kitsuExternalIds(1, undefined, true), KitsuUnavailableError);
  const relaxed = load({ request: pages(), strictRequest: pages() });
  assert.equal(await relaxed.kitsuExternalIds(1), null);
});

test("a mapping row that cannot be read leaves the answer unread, not empty", async () => {
  const row = (attributes: object, item = { type: "anime", id: "1" }) => ({
    type: "mappings",
    attributes,
    relationships: { item: { data: item } },
  });
  const broken = {
    "a row that is no mapping": [{ type: "anime", attributes: { canonicalTitle: "x" } }],
    "a row for another title": [
      row({ externalSite: "anilist/anime", externalId: "5" }, { type: "anime", id: "2" }),
    ],
    "two AniList ids": [
      row({ externalSite: "anilist/anime", externalId: "5" }),
      row({ externalSite: "anilist/anime", externalId: "6" }),
    ],
  };
  for (const [name, data] of Object.entries(broken)) {
    const answer = { data, links: { next: null }, meta: { count: data.length } };
    const api = load({ request: async () => answer, strictRequest: async () => answer });
    await assert.rejects(api.kitsuExternalIds(1, undefined, true), KitsuUnavailableError, name);
    assert.equal(await api.kitsuExternalIds(1), null, name);
  }
});
