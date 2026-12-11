import { useCallback, useEffect, useRef, useState } from "react";
import { useTrackerStatusVersion } from "@/lib/tracker-status-events";
import { isAnilistNotFound } from "./errors";
import { anilistLoadRetry } from "./load-retry";
import { fetchListEntry, type ListEntryInfo } from "./mutations";
import { useAnilist } from "./provider";
import { knownWithoutAnilistId, resolveAnilistMediaIdStrict } from "./sync";

/** The request of a load that failed: the AniList id lookup or the list entry. */
export type AnilistLoadStep = "id" | "entry";

export type AnilistEntryLoad =
  | { state: "off" }
  | { state: "unmapped" }
  | { state: "loading" }
  | { state: "failed"; step: AnilistLoadStep }
  /** `loadId` changes with every load, so state copied from `info` can be keyed by it. */
  | { state: "ready"; mediaId: number; info: ListEntryInfo; loadId: number };

type Load = Extract<AnilistEntryLoad, { state: "loading" | "failed" | "ready" }>;

// Tagged with its title, so another title never shows this one's state, not
// even for the render before its own load starts.
type TitleLoad = { harborId: string; unmapped: boolean; load: Load };

function initialLoad(harborId: string): TitleLoad {
  return { harborId, unmapped: knownWithoutAnilistId(harborId), load: { state: "loading" } };
}

/**
 * A title's AniList list entry, loaded the same way for the detail page's
 * AniList button and its "..." menu. A load that failed retries twice by
 * itself; one that a service refuses for a known time (a rate limit, a mapping
 * service's failure window) waits that out and counts as loading. A title with
 * no AniList id stays hidden, also while it is checked again.
 */
export function useAnilistEntry(harborId: string): {
  load: AnilistEntryLoad;
  /** Loads again at once, with fresh automatic retries. */
  retry: () => void;
} {
  const { isConnected } = useAnilist();
  const trackerStatusVersion = useTrackerStatusVersion();
  const [titleLoad, setTitleLoad] = useState(() => initialLoad(harborId));
  const [attempt, setAttempt] = useState(0);
  const autoRetries = useRef(0);
  const loadedTitle = useRef(harborId);
  const loads = useRef(0);

  useEffect(() => {
    if (!isConnected) {
      autoRetries.current = 0;
      return;
    }
    if (loadedTitle.current !== harborId) {
      loadedTitle.current = harborId;
      autoRetries.current = 0;
    }
    const update = (change: (current: TitleLoad) => TitleLoad) =>
      setTitleLoad((current) =>
        change(current.harborId === harborId ? current : initialLoad(harborId)),
      );
    update((current) => ({ ...current, load: { state: "loading" } }));
    let cancelled = false;
    let timer: number | undefined;
    void (async () => {
      let step: AnilistLoadStep = "id";
      try {
        const mediaId = await resolveAnilistMediaIdStrict(harborId);
        if (cancelled) return;
        // No AniList id is known for this title, so there is nothing to retry.
        update((current) => ({ ...current, unmapped: mediaId == null }));
        if (mediaId == null) return;
        step = "entry";
        // A failed request is not proof that the anime is absent from the list.
        // Keep the entry hidden until the service confirms a real entry or null.
        const info = await fetchListEntry(mediaId);
        if (cancelled) return;
        autoRetries.current = 0;
        const loadId = ++loads.current;
        update((current) => ({ ...current, load: { state: "ready", mediaId, info, loadId } }));
      } catch (error) {
        if (cancelled) return;
        // The mapped id is gone from AniList, which no retry can change.
        if (isAnilistNotFound(error)) {
          update((current) => ({ ...current, unmapped: true }));
          return;
        }
        const retry = anilistLoadRetry(error, autoRetries.current);
        // Waiting out a block is still loading: a click could only be refused.
        update((current) => ({
          ...current,
          load: retry?.blocked ? { state: "loading" } : { state: "failed", step },
        }));
        if (retry) {
          timer = window.setTimeout(() => {
            autoRetries.current += 1;
            setAttempt((value) => value + 1);
          }, retry.delayMs);
        }
      }
    })();
    return () => {
      cancelled = true;
      if (timer != null) window.clearTimeout(timer);
    };
  }, [harborId, isConnected, attempt, trackerStatusVersion]);

  const retry = useCallback(() => {
    autoRetries.current = 0;
    setAttempt((value) => value + 1);
  }, []);

  const current = titleLoad.harborId === harborId ? titleLoad : initialLoad(harborId);
  if (!isConnected) return { load: { state: "off" }, retry };
  if (current.unmapped) return { load: { state: "unmapped" }, retry };
  return { load: current.load, retry };
}
