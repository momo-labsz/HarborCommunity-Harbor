import { isWebOsTv } from "@/lib/platform";
import { createContext, useContext, useState, type ReactNode } from "react";
import { useSettings } from "@/lib/settings";
import { HANDOFF_STEPS } from "@/lib/tv-handoff/handoff-protocol";
import { useTvHandoff, type TvHandoff } from "@/lib/tv-handoff/use-tv-handoff";
import { useHandoffApply } from "./bp-handoff-apply";

/**
 * The host lives above the steps, not inside the phone screen.
 *
 * `startHandoffHost` is a module singleton that `useTvHandoff` stops on
 * unmount, so hanging it off the phone screen meant one press of Back or
 * Continue invalidated the code the user was mid-scan on. Held here it survives
 * the whole flow, and a delivery that arrives while the TV has moved on to the
 * Stremio screen still lands.
 */
const Ctx = createContext<(TvHandoff & { enable: () => void }) | null>(null);

export function BpHandoffProvider({
  active,
  onFinish,
  children,
}: {
  active: boolean;
  onFinish?: () => void;
  children: ReactNode;
}) {
  const [enabled, setEnabled] = useState(false);
  const { settings, update } = useSettings();
  const apply = useHandoffApply();
  const handoff = useTvHandoff({
    active,
    servingEnabled: isWebOsTv() ? enabled : settings.remoteControlEnabled,
    steps: HANDOFF_STEPS,
    onPayload: apply,
    onFinish,
  });
  function enable() {
    if (isWebOsTv()) setEnabled(true);
    else update({ remoteControlEnabled: true });
  }
  return <Ctx.Provider value={{ ...handoff, enable }}>{children}</Ctx.Provider>;
}

export function useBpHandoff() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useBpHandoff outside BpHandoffProvider");
  return v;
}
