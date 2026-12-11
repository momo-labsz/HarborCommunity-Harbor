const AUTO_RETRIES = 2;
const RETRY_MS = 15_000;
// Retry-After counts whole seconds, so a retry sent exactly on it can still
// land inside the block's last second.
const BLOCK_MARGIN_MS = 1_000;

export type AnilistLoadRetry = { delayMs: number; blocked: boolean };

/**
 * When a failed AniList load should run again by itself, or null once the
 * automatic retries are used up and the next one is left to the user. An error
 * that says how long its service refuses (AniList's rate limit, a mapping
 * service's remembered failure) is waited out: any request sent sooner is
 * refused.
 */
export function anilistLoadRetry(error: unknown, autoRetriesUsed: number): AnilistLoadRetry | null {
  if (autoRetriesUsed >= AUTO_RETRIES) return null;
  const wait = (error as { retryAfterMs?: unknown } | null)?.retryAfterMs;
  if (typeof wait === "number") return { delayMs: wait + BLOCK_MARGIN_MS, blocked: true };
  return { delayMs: RETRY_MS, blocked: false };
}
