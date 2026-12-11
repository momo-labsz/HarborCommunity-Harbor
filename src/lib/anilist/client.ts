import { ANILIST_GRAPHQL_URL } from "./config";
import { getSession } from "./session";
import { safeFetch } from "@/lib/safe-fetch";
import { AnilistApiError } from "./errors";
export { AnilistApiError } from "./errors";

type GraphqlResponse<T> = { data?: T; errors?: Array<{ message: string }> };

// AniList's anonymous bucket is shared by every read-only surface. Once it is
// exhausted, retrying immediately only burns more requests, so reads fail fast
// for the retry window instead of sleeping inside the request.
let anonymousCooldownUntil = 0;
// Authenticated limits are per-token and bursty; one short retry absorbs a
// transient 429 without holding a page for the full Retry-After window.
const AUTH_RETRY_MAX_MS = 5_000;
// A signed-in 429 that outlasts the short retry blocks that token until
// Retry-After ends. Reads with it fail fast instead of spending more requests,
// and writes that start during the block wait it out; a write that meets the
// block itself still fails. Another token, such as a new sign-in's, is not held.
const authBlocks = new Map<string, number>();

function authBlockLeftMs(token: string | null | undefined): number {
  const until = token ? authBlocks.get(token) : undefined;
  return until === undefined ? 0 : until - Date.now();
}

function isMutation(query: string): boolean {
  return /^\s*mutation\b/.test(query);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
  });
}

/**
 * Resolves once no signed-in rate limit block holds the token: by default the
 * one signed in when each check runs.
 */
export async function waitOutAnilistCooldown(signal?: AbortSignal, token?: string): Promise<void> {
  const left = () => authBlockLeftMs(token ?? getSession()?.accessToken);
  for (let ms = left(); ms > 0; ms = left()) await sleep(ms, signal);
}

function rateLimitWaitMs(retryAfter: string | null): number {
  const retry = Number(retryAfter ?? "60");
  const seconds = Number.isFinite(retry) ? Math.min(Math.max(retry, 1), 60) : 60;
  return seconds * 1000;
}

function doFetch(
  query: string,
  variables: Record<string, unknown>,
  token: string | null,
  signal?: AbortSignal,
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const deadline = AbortSignal.timeout(15000);
  return safeFetch(ANILIST_GRAPHQL_URL, {
    method: "POST",
    signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
    headers,
    body: JSON.stringify({ query, variables }),
  });
}

export async function anilistRequest<T>(
  query: string,
  variables: Record<string, unknown> = {},
  accessToken?: string,
  skipAuth = false,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const token = skipAuth ? null : (accessToken ?? getSession()?.accessToken ?? null);
  // The cooldown applies to the anonymous bucket whether the caller opted out
  // of auth explicitly or simply has no token.
  const anonymous = !token;
  if (anonymous) {
    const cooldownMs = anonymousCooldownUntil - Date.now();
    if (cooldownMs > 0) {
      throw new AnilistApiError(429, "anonymous rate limit cooldown", cooldownMs);
    }
  } else if (isMutation(query)) {
    await waitOutAnilistCooldown(signal, token);
  } else {
    const cooldownMs = authBlockLeftMs(token);
    if (cooldownMs > 0) {
      throw new AnilistApiError(429, "signed-in rate limit cooldown", cooldownMs);
    }
  }

  let res = await doFetch(query, variables, token, signal);

  if (res.status === 429) {
    const body = await res.text().catch(() => "");
    if (anonymous) {
      const retryAfterMs = rateLimitWaitMs(res.headers.get("retry-after"));
      anonymousCooldownUntil = Math.max(anonymousCooldownUntil, Date.now() + retryAfterMs);
      throw new AnilistApiError(429, body, retryAfterMs);
    }
    const waitMs = Math.min(rateLimitWaitMs(res.headers.get("retry-after")), AUTH_RETRY_MAX_MS);
    await sleep(waitMs, signal);
    res = await doFetch(query, variables, token, signal);
    if (res.status === 429) {
      const retryAfterMs = rateLimitWaitMs(res.headers.get("retry-after"));
      const until = Date.now() + retryAfterMs;
      if (authBlockLeftMs(token) < retryAfterMs) authBlocks.set(token, until);
      throw new AnilistApiError(429, await res.text().catch(() => ""), retryAfterMs);
    }
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new AnilistApiError(res.status, body);
  }

  const json = (await res.json()) as GraphqlResponse<T>;
  if (json.errors && json.errors.length > 0) {
    throw new AnilistApiError(200, json.errors.map((e) => e.message).join("; "));
  }
  if (!json.data) throw new AnilistApiError(200, "Missing GraphQL data");
  return json.data as T;
}
