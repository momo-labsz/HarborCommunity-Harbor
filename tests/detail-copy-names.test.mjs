import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import ts from "typescript";

function load(file, deps) {
  const output = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const api = {};
  new Function("require", "exports", output)((name) => {
    assert.ok(name in deps, name);
    return deps[name];
  }, api);
  return api;
}

function page() {
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/" });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(document.getElementById("root"));
  const copied = [];
  const menus = [];
  const icon = () => null;
  return {
    copied,
    deps: {
      react: React,
      "react/jsx-runtime": jsx,
      "lucide-react": { Copy: icon, Heart: icon, UserRound: icon },
      "@/components/poster": { Poster: () => null },
      "@/components/rank-badge": { RankBadge: () => null },
      "@/components/context-menu/content-actions": {
        copyContextText: async (text) => void copied.push(text),
      },
      "@/lib/rankings": { useRankings: () => ({ rank: () => undefined }) },
      "@/lib/view": { useView: () => ({ openPerson: () => {} }) },
      "@/lib/context-menu": { useContextMenu: () => ({ open: (_, menu) => menus.push(menu) }) },
      "@/lib/i18n": { useT: () => (text) => text },
      "@/lib/character-favorites": {
        useCharacterFavorites: () => ({ toggle: () => {} }),
        useIsCharacterFavorite: () => false,
      },
    },
    render: (element) => React.act(() => root.render(element)),
    /** The menu a right click on the card opens: its entries by label. */
    async menuOf(selector) {
      const card = document.querySelector(selector);
      await React.act(() =>
        card.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true })),
      );
      const menu = menus.at(-1);
      assert.ok(menu, "a right click opens a menu");
      return { label: menu.label, entries: menu.actions() };
    },
    async close() {
      await React.act(() => root.unmount());
      dom.window.close();
    },
  };
}

const labels = (entries) => entries.map((entry) => entry.label);
const pick = (entries, label) => entries.find((entry) => entry.label === label).run();

test("the alternative titles of an anime can be selected, so they can be copied", async () => {
  const f = page();
  try {
    const { AnimeTitlesBlock } = load("../src/views/detail/anime-titles-block.tsx", f.deps);
    await f.render(
      React.createElement(AnimeTitlesBlock, {
        primaryTitle: "Hunter x Hunter",
        details: {
          nativeTitle: "ハンター×ハンター",
          romajiTitle: "HUNTER×HUNTER",
          englishTitle: "Hunter x Hunter",
          synonyms: ["HxH (2011)", "헌터x헌터"],
        },
      }),
    );
    const selectable = [...document.querySelectorAll(".select-text")].map((el) => el.textContent);
    assert.deepEqual(selectable, ["ハンター×ハンター", "HUNTER×HUNTER", "HxH (2011)", "헌터x헌터"]);
  } finally {
    await f.close();
  }
});

test("a right click on a cast card offers the actor's and the character's name to copy", async () => {
  const f = page();
  try {
    const { CastCard } = load("../src/views/detail/cast-card.tsx", f.deps);
    await f.render(
      React.createElement(CastCard, {
        cast: { id: 7, name: "Megumi Han", character: "Gon Freecss", profilePath: null },
      }),
    );
    const menu = await f.menuOf("[data-person-card]");
    assert.deepEqual(labels(menu.entries), ["View person", "Copy name", "Copy character name"]);
    await pick(menu.entries, "Copy name");
    await pick(menu.entries, "Copy character name");
    assert.deepEqual(f.copied, ["Megumi Han", "Gon Freecss"]);
  } finally {
    await f.close();
  }
});

test("a cast card without a page or a character still offers the name to copy", async () => {
  const f = page();
  try {
    const { CastCard } = load("../src/views/detail/cast-card.tsx", f.deps);
    await f.render(
      React.createElement(CastCard, { cast: { id: -1, name: "Someone", profilePath: null } }),
    );
    const menu = await f.menuOf("[data-person-card]");
    assert.deepEqual(labels(menu.entries), ["Copy name"]);
  } finally {
    await f.close();
  }
});

test("a right click on an anime character offers its name, and its native name when known", async () => {
  const f = page();
  try {
    const { CharacterCard } = load("../src/views/detail/character-card.tsx", f.deps);
    await f.render(
      React.createElement(CharacterCard, {
        character: { id: 30, name: "Killua Zoldyck", nativeName: "キルア゠ゾルディック" },
      }),
    );
    const menu = await f.menuOf("[data-character-card]");
    assert.equal(menu.label, "Killua Zoldyck");
    assert.deepEqual(labels(menu.entries), ["Copy name", "Copy native name"]);
    await pick(menu.entries, "Copy native name");
    assert.deepEqual(f.copied, ["キルア゠ゾルディック"]);

    await f.render(
      React.createElement(CharacterCard, { character: { id: 31, name: "Leorio Paradinight" } }),
    );
    assert.deepEqual(labels((await f.menuOf("[data-character-card]")).entries), ["Copy name"]);
  } finally {
    await f.close();
  }
});
