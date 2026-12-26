import { useCallback } from "react";
import { useAuth } from "@/lib/auth";
import { signInWithHandoff } from "@/lib/account/identity";
import { useSettings } from "@/lib/settings";
import type { HandoffPayload } from "@/lib/tv-handoff/handoff-protocol";

/**
 * Turns a delivery from the phone into live state on this TV. The transport
 * hands these up already bound to a claimed client, so the only job here is to
 * put each value where the rest of Harbor reads it. Throwing refuses the step,
 * which the phone sees as `applyFailed` and can retry.
 */
export function useHandoffApply(): (payload: HandoffPayload) => Promise<void> {
  const { update } = useSettings();
  const { signInWithKey } = useAuth();

  return useCallback(
    async (payload: HandoffPayload) => {
      if (payload.step === "tmdb") {
        update({ tmdbKey: payload.key.trim() });
        return;
      }
      if (payload.step === "stremio") {
        await signInWithKey(payload.authKey);
        return;
      }
      await signInWithHandoff(payload.session, payload.refresh ?? null);
    },
    [update, signInWithKey],
  );
}
