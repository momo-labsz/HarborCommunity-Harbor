import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import * as votes from "../src/lib/rating-with-votes.ts";

const t = (key: string, vars: Record<string, unknown> = {}) =>
  key.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name]));
const nothing = () => {};
const modules: Record<string, unknown> = {
  react: React,
  "react/jsx-runtime": jsx,
  "@/lib/i18n": { useT: () => t },
  "@/lib/settings": { useSettings: () => ({ settings: {} }) },
  "@/lib/view": { useView: () => ({}) },
  "@/lib/providers/podcast-criticism": { useCriticism: () => [] },
  "@/lib/format-money": { compactUsd: () => null },
  "@/lib/rating-with-votes": votes,
};
const idle = new Proxy({}, { get: (_, name) => (name === "__esModule" ? true : nothing) });
/** Runs one screen file; whatever it imports beyond the modules above draws and does nothing. */
function screen(path: string) {
  const source = readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const exports: Record<string, any> = {};
  new Function("require", "exports", outputText)((name: string) => modules[name] ?? idle, exports);
  return exports;
}
const { InfoBlock } = screen("views/detail/info-block.tsx");
const { bpFactRows } = screen("views/big-picture/bp-facts.tsx");

/** A title page's details with nothing in them but the rating. */
const rated = (rating: string | undefined, voteCount: number) =>
  new Proxy({ rating, voteCount, kind: "movie" } as Record<string, unknown>, {
    get: (known, name) => (name in known ? known[name as string] : textFields.has(name) ? "" : []),
  });
const textFields = new Set<string | symbol>(
  "status title originalTitle releaseDate runtime budget revenue imdbId year".split(" "),
);

const places: Record<string, (detail: unknown) => string | undefined> = {
  "the title page": (detail) =>
    /<dd[^>]*>(.*?)<\/dd>/.exec(renderToStaticMarkup(<InfoBlock detail={detail} />))?.[1],
  "Big Picture": (detail) =>
    bpFactRows(detail, t).find(([label]: [string, string]) => label === "Rating")?.[1],
};

for (const [place, rating] of Object.entries(places)) {
  test(`${place} names the votes behind a rating only when there are any`, () => {
    assert.equal(rating(rated("8.4", 12)), "8.4 · 12 votes");
    assert.equal(rating(rated("8.4", 0)), "8.4");
    assert.equal(rating(rated(undefined, 0)), undefined);
  });
}
