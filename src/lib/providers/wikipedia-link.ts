import { useEffect, useState } from "react";
import { lruSet } from "../cache";
import { useUiLanguage } from "@/lib/i18n";
import { safeFetch } from "@/lib/safe-fetch";

const CACHE_KEY = "harbor.wikipedia.link.v1";
const STALE_MS = 30 * 24 * 60 * 60 * 1000;
const CACHE_MAX = 200;
const QUERY_TIMEOUT_MS = 12000;
const FALLBACK_LANGUAGE = "en";

const QUERY = `SELECT ?article WHERE {
  ?f wdt:P345 "IMDB_ID" .
  ?article schema:about ?f ; schema:isPartOf ?site .
  VALUES ?site { SITES }
}
LIMIT 8`;

type Entry = { url: string | null; fetchedAt: number };

const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<string | null>>();
let loaded = false;
let saveTimer: number | null = null;

function load() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw) as Record<string, Entry>;
    for (const [k, v] of Object.entries(obj)) cache.set(k, v);
  } catch {
    /* ignore */
  }
}

function persistSoon() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(cache)));
    } catch {
      /* ignore */
    }
  }, 5000);
}

function wikiHost(language: string): string {
  return `${language}.wikipedia.org`;
}

function articleOn(urls: string[], host: string): string | null {
  for (const url of urls) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" && parsed.hostname === host) return url;
    } catch {
      /* not a URL */
    }
  }
  return null;
}

async function askWikidata(imdbId: string, languages: string[]): Promise<string[] | null> {
  const sites = languages.map((language) => `<https://${wikiHost(language)}/>`).join(" ");
  const query = QUERY.replace("IMDB_ID", imdbId).replace("SITES", sites);
  const url = `https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}&format=json`;
  const abort = new AbortController();
  const timer = window.setTimeout(() => abort.abort(), QUERY_TIMEOUT_MS);
  try {
    const res = await safeFetch(url, {
      headers: { Accept: "application/sparql-results+json" },
      signal: abort.signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      results?: { bindings?: Array<{ article?: { value?: string } }> };
    };
    const rows = json?.results?.bindings;
    if (!Array.isArray(rows)) return null;
    return rows.map((row) => row.article?.value ?? "").filter(Boolean);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

function cached(key: string): Entry | null {
  load();
  const hit = cache.get(key);
  if (!hit || Date.now() - hit.fetchedAt > STALE_MS) return null;
  return hit;
}

/** The title's Wikipedia article in `language`, or the English one when that wiki has none. */
export async function fetchWikipediaLink(imdbId: string, language: string): Promise<string | null> {
  if (!/^tt\d+$/.test(imdbId) || !/^[a-z]{2,3}$/.test(language)) return null;
  const key = `${language}|${imdbId}`;
  const hit = cached(key);
  if (hit) return hit.url;
  const pending = inflight.get(key);
  if (pending) return pending;
  const p = (async () => {
    const languages = [...new Set([language, FALLBACK_LANGUAGE])];
    const urls = await askWikidata(imdbId, languages);
    if (urls === null) return null;
    let found: string | null = null;
    for (const candidate of languages) {
      found = articleOn(urls, wikiHost(candidate));
      if (found) break;
    }
    lruSet(cache, key, { url: found, fetchedAt: Date.now() }, CACHE_MAX);
    persistSoon();
    return found;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export function useWikipediaLink(imdbId?: string): string | null {
  const language = useUiLanguage();
  const [link, setLink] = useState<{ key: string; url: string } | null>(null);
  const key = imdbId ? `${language}|${imdbId}` : "";
  useEffect(() => {
    if (!imdbId) return;
    let alive = true;
    void fetchWikipediaLink(imdbId, language).then((url) => {
      if (alive && url) setLink({ key, url });
    });
    return () => {
      alive = false;
    };
  }, [imdbId, language, key]);
  return link && link.key === key ? link.url : null;
}
