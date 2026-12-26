import type { TmdbDetail } from "@/lib/providers/tmdb/tmdb-details";

/** "8.4 · 1,204 votes"; just the rating when its source gives no votes. */
export function ratingWithVotes(
  { rating, voteCount }: Pick<TmdbDetail, "rating" | "voteCount">,
  t: (key: string, vars: Record<string, string>) => string,
): string | undefined {
  if (!rating || voteCount <= 0) return rating;
  return `${rating} · ${t("{n} votes", { n: voteCount.toLocaleString() })}`;
}
