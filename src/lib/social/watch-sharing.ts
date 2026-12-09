import { useEffect, useSyncExternalStore } from "react";
import { currentAuthor, subscribeAuthor } from "@/lib/theme-auth";
import { setOwnProfileSink, type OwnProfileFields } from "./own-profile-sink";

type SharingFields = OwnProfileFields;

// Unknown until the owner's profile is read, and unknown means share nothing.
let known: { authorId: string; shares: boolean } | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

function fold(handle: string): string {
  return handle
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim()
    .toLowerCase();
}

export function recordOwnSharing(summary: SharingFields | null | undefined): void {
  const author = currentAuthor();
  if (!summary?.isOwner || !author?.id || !author.handle || !summary.handle) return;
  if (fold(summary.handle) !== fold(author.handle)) return;
  if (summary.shareActivity === undefined && summary.private !== true) return;
  const shares = summary.shareActivity === true && summary.private !== true;
  if (known?.authorId === author.id && known.shares === shares) return;
  known = { authorId: author.id, shares };
  emit();
}

setOwnProfileSink(recordOwnSharing);

export function sharesWatchActivity(): boolean {
  const authorId = currentAuthor()?.id;
  return !!authorId && known?.authorId === authorId && known.shares;
}

export function subscribeWatchSharing(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Reads the signed-in profile once at a time; every caller shares the same request. */
export function refreshOwnSharing(): Promise<void> {
  const author = currentAuthor();
  if (!author?.handle) return Promise.resolve();
  if (inflight) return inflight;
  const handle = author.handle;
  inflight = import("@/views/profile/profile-api")
    .then(({ fetchSummary }) => fetchSummary(handle))
    .then(() => {})
    .catch(() => {})
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

let watching = 0;
function onAuthorChange(): void {
  if (known && known.authorId !== currentAuthor()?.id) {
    known = null;
    emit();
  }
  void refreshOwnSharing();
}

function startWatching(): () => void {
  watching += 1;
  if (watching > 1) return stopWatching;
  const offAuthor = subscribeAuthor(onAuthorChange);
  const refresh = () => void refreshOwnSharing();
  window.addEventListener("online", refresh);
  window.addEventListener("focus", refresh);
  void refreshOwnSharing();
  stopAll = () => {
    offAuthor();
    window.removeEventListener("online", refresh);
    window.removeEventListener("focus", refresh);
  };
  return stopWatching;
}

let stopAll: () => void = () => {};
function stopWatching(): void {
  watching -= 1;
  if (watching === 0) stopAll();
}

export function useSharesWatchActivity(): boolean {
  useEffect(() => startWatching(), []);
  return useSyncExternalStore(subscribeWatchSharing, sharesWatchActivity, () => false);
}
