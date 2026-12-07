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

function browser() {
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/" });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  return dom;
}

const article = (url) => ({ article: { value: url } });

/** The Wikipedia lookup with Wikidata's answer replaced by `rows` (null: the request failed). */
function lookup(rows, language = "en") {
  const dom = browser();
  const asked = [];
  const api = load("../src/lib/providers/wikipedia-link.ts", {
    react: React,
    "../cache": load("../src/lib/cache.ts", {}),
    "@/lib/i18n": { useUiLanguage: () => language },
    "@/lib/safe-fetch": {
      safeFetch: async (url) => {
        asked.push(decodeURIComponent(url));
        if (rows === null) return { ok: false };
        return { ok: true, json: async () => ({ results: { bindings: rows } }) };
      },
    },
  });
  return { ...api, asked, close: () => dom.window.close() };
}

test("the Wikipedia article in the display language is preferred", async () => {
  const f = lookup([
    article("https://en.wikipedia.org/wiki/The_Shawshank_Redemption"),
    article("https://de.wikipedia.org/wiki/Die_Verurteilten"),
  ]);
  assert.equal(
    await f.fetchWikipediaLink("tt0111161", "de"),
    "https://de.wikipedia.org/wiki/Die_Verurteilten",
  );
  assert.equal(f.asked.length, 1);
  assert.match(f.asked[0], /wdt:P345 "tt0111161"/);
  assert.match(f.asked[0], /<https:\/\/de\.wikipedia\.org\/>/);
  assert.match(f.asked[0], /<https:\/\/en\.wikipedia\.org\/>/);
  f.close();
});

test("the English article stands in when the display language has none", async () => {
  const f = lookup([article("https://en.wikipedia.org/wiki/The_Shawshank_Redemption")]);
  assert.equal(
    await f.fetchWikipediaLink("tt0111161", "tr"),
    "https://en.wikipedia.org/wiki/The_Shawshank_Redemption",
  );
  f.close();
});

test("a title without an article, or an answer that is not Wikipedia, gives no link", async () => {
  const none = lookup([]);
  assert.equal(await none.fetchWikipediaLink("tt0000001", "en"), null);
  none.close();

  const foreign = lookup([
    article("https://en.wikipedia.org.example.com/wiki/Trap"),
    article("javascript:alert(1)"),
  ]);
  assert.equal(await foreign.fetchWikipediaLink("tt0000002", "en"), null);
  foreign.close();
});

test("an id that is not an IMDb id is never sent to Wikidata", async () => {
  const f = lookup([article("https://en.wikipedia.org/wiki/Anything")]);
  assert.equal(await f.fetchWikipediaLink("kitsu:42765", "en"), null);
  assert.equal(await f.fetchWikipediaLink('tt1" . ?x ?y ?z . #', "en"), null);
  assert.equal(f.asked.length, 0);
  f.close();
});

test("a title is looked up once, and a failed request is tried again", async () => {
  const hit = lookup([article("https://en.wikipedia.org/wiki/The_Shawshank_Redemption")]);
  await hit.fetchWikipediaLink("tt0111161", "en");
  await hit.fetchWikipediaLink("tt0111161", "en");
  assert.equal(hit.asked.length, 1);
  hit.close();

  const failed = lookup(null);
  assert.equal(await failed.fetchWikipediaLink("tt0111161", "en"), null);
  assert.equal(await failed.fetchWikipediaLink("tt0111161", "en"), null);
  assert.equal(failed.asked.length, 2);
  failed.close();
});

test("the link shown always belongs to the title on screen", async () => {
  const f = lookup([article("https://en.wikipedia.org/wiki/The_Shawshank_Redemption")]);
  const root = createRoot(document.getElementById("root"));
  const seen = [];
  const Probe = ({ imdbId }) => {
    seen.push(f.useWikipediaLink(imdbId));
    return null;
  };
  await React.act(() => root.render(jsx.jsx(Probe, { imdbId: "tt0111161" })));
  assert.equal(seen.at(-1), "https://en.wikipedia.org/wiki/The_Shawshank_Redemption");

  seen.length = 0;
  await React.act(() => root.render(jsx.jsx(Probe, { imdbId: "kitsu:42765" })));
  assert.deepEqual([...new Set(seen)], [null], "the last title's link is never shown for this one");

  await React.act(() => root.unmount());
  f.close();
});

const DETAIL = {
  kind: "movie",
  title: "The Shawshank Redemption",
  originalTitle: "The Shawshank Redemption",
  year: 1994,
  imdbId: "tt0111161",
  status: "Released",
  directors: [],
  networksRich: [],
  productionCompaniesRich: [],
  productionCompanies: [],
  productionCountriesRich: [],
  spokenLanguagesRich: [],
  genres: [],
  numberOfSeasons: 0,
  numberOfEpisodes: 0,
  voteCount: 0,
};

/** The Information block of a title, with every other row's data source switched off. */
function infoBlock({ wikipedia }) {
  const dom = browser();
  const root = createRoot(document.getElementById("root"));
  const opened = [];
  const asked = [];
  const { InfoBlock } = load("../src/views/detail/info-block.tsx", {
    react: React,
    "react/jsx-runtime": jsx,
    "@/lib/format-money": { compactUsd: () => null },
    "@/lib/feed/tags": { MOVIE_GENRES: {}, TV_GENRES: {} },
    "@/lib/providers/musicbrainz-soundtrack": { useFilmSoundtrack: () => null },
    "@/lib/providers/tmdb": { tmdbCompanyIdByName: async () => null },
    "@/lib/providers/podcast-criticism": { useCriticism: () => [] },
    "@/lib/providers/wikidata-graph": { useAdaptationFamily: () => null },
    "@/lib/providers/wikipedia-link": {
      useWikipediaLink: (imdbId) => {
        asked.push(imdbId);
        return wikipedia;
      },
    },
    "@/lib/social/link-out-activation": load("../src/lib/social/link-out-activation.ts", {}),
    "@/lib/settings": { useSettings: () => ({ settings: { tmdbKey: "" } }) },
    "@/lib/view": { useView: () => ({ openFilter: () => {}, setView: () => {} }) },
    "@/lib/window": { openUrl: (url) => void opened.push(url) },
    "@/lib/i18n": { useT: () => (text) => text },
    "./adaptation-row": { AdaptationRow: () => null },
    "./criticism-row": { CriticismRow: () => null },
    "./production-rows": { productionRows: () => [] },
    "./use-production-facts": { useProductionFacts: () => null },
    "./soundtrack-row": { SoundtrackRow: () => null },
  });
  return {
    opened,
    asked,
    render: (detail, isAnime = false) =>
      React.act(() => root.render(jsx.jsx(InfoBlock, { detail, isAnime }))),
    /** The buttons of the row with this label, by their text. */
    row(label) {
      const term = [...document.querySelectorAll("dt")].find((dt) => dt.textContent === label);
      if (!term) return null;
      return Object.fromEntries(
        [...term.parentElement.querySelectorAll("button")].map((b) => [b.textContent, b]),
      );
    },
    click: (button) =>
      React.act(() => button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))),
    async close() {
      await React.act(() => root.unmount());
      dom.window.close();
    },
  };
}

test("Information links to the official website and to Wikipedia", async () => {
  const f = infoBlock({ wikipedia: "https://en.wikipedia.org/wiki/The_Shawshank_Redemption" });
  await f.render({ ...DETAIL, homepage: "https://www.warnerbros.com/movies/shawshank-redemption" });

  const links = f.row("Links");
  assert.deepEqual(Object.keys(links), ["Official website", "Wikipedia"]);
  assert.deepEqual(f.asked.at(-1), "tt0111161");

  await f.click(links["Official website"]);
  await f.click(links["Wikipedia"]);
  assert.deepEqual(f.opened, [
    "https://www.warnerbros.com/movies/shawshank-redemption",
    "https://en.wikipedia.org/wiki/The_Shawshank_Redemption",
  ]);
  await f.close();
});

test("only the link that exists is shown, and no row when there is none", async () => {
  const f = infoBlock({ wikipedia: null });
  await f.render({ ...DETAIL, homepage: "https://example.org/film" });
  assert.deepEqual(Object.keys(f.row("Links")), ["Official website"]);

  await f.render({ ...DETAIL, homepage: "" });
  assert.equal(f.row("Links"), null);
  assert.ok(f.row("Status"), "the other rows are still there");
  await f.close();
});

test("a homepage that is not a web address is not offered", async () => {
  const f = infoBlock({ wikipedia: null });
  await f.render({ ...DETAIL, homepage: "javascript:alert(1)" });
  assert.equal(f.row("Links"), null);
  await f.close();
});

test("an anime page asks for its Wikipedia article too", async () => {
  const f = infoBlock({ wikipedia: "https://en.wikipedia.org/wiki/Jujutsu_Kaisen_(TV_series)" });
  await f.render({ ...DETAIL, kind: "tv", imdbId: "tt12343534" }, true);
  assert.deepEqual(Object.keys(f.row("Links")), ["Wikipedia"]);
  await f.close();
});
