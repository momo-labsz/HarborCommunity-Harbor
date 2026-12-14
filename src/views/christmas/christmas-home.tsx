import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocalDay } from "@/hooks/use-local-day";
import { CHRISTMAS_HOME_PICKS } from "@/lib/christmas";
import { isChristmasSeason } from "@/lib/christmas-season";
import { focusTvPageDefault } from "@/lib/keyboard-navigation";
import { useOnboarding } from "@/lib/onboarding";
import { useSettings } from "@/lib/settings";
import type { HomeRow } from "@/views/home/home-types";
import { ChristmasInvitation } from "./christmas-entry";

const NO_ROWS: HomeRow[] = [];
const HOME_ROWS: HomeRow[] = [
  {
    key: "christmas-picks",
    type: "movie",
    name: "Christmas Picks",
    metas: [...CHRISTMAS_HOME_PICKS],
    page: 1,
    hasMore: false,
    noDedup: true,
  },
];

const Section = lazy(() =>
  import("./christmas-view").then((module) => ({ default: module.ChristmasView })),
);

export type ChristmasSection = {
  /** True while the Christmas page covers Home. */
  open: boolean;
  invitation: ReactNode | undefined;
  placement: "small" | "below-hero";
  /** The hand-picked row Home shows in season; empty when Christmas is switched off. */
  homeRows: HomeRow[];
  surface: ReactNode;
};

/** December's seasonal section: the Home invitation and the page it opens over Home. */
export function useChristmasSection(active: boolean): ChristmasSection {
  const { isDismissed, dismiss } = useOnboarding();
  const { settings, update } = useSettings();
  const banner = settings.christmasBanner ?? "small";
  const enabled = isChristmasSeason(useLocalDay(true)) && banner !== "disabled";
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const [entryToken, setEntryToken] = useState(0);
  const close = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => {
      const invitation = document.querySelector<HTMLElement>("[data-christmas-invitation]");
      if (invitation) invitation.focus({ preventScroll: true });
      else focusTvPageDefault();
    });
  }, []);
  const openSection = useCallback(() => {
    setOpened(true);
    setEntryToken((n) => n + 1);
    setOpen(true);
  }, []);
  // Stable element identity, so the memoized Home does not re-render with this hook's owner.
  const invitation = useMemo(
    () =>
      enabled ? (
        <ChristmasInvitation
          collapsed={banner === "small" && isDismissed("christmas")}
          onDismiss={() => {
            dismiss("christmas");
            update({ christmasBanner: "small" });
          }}
          onOpen={openSection}
        />
      ) : undefined,
    [enabled, banner, isDismissed, dismiss, update, openSection],
  );
  // Switched off or out of season, the page closes too: Home stays mounted under Settings.
  // Focus moves only while the page is on screen; under Settings it stays where the user is.
  useEffect(() => {
    if (enabled || !open) return;
    if (active) close();
    else setOpen(false);
  }, [enabled, open, active, close]);
  // Read here as well, so the page is not drawn for one frame before the effect runs.
  const shown = open && enabled;
  return {
    open: shown,
    invitation,
    placement: banner === "below-hero" ? "below-hero" : "small",
    homeRows: enabled && settings.homeMode !== "classic" ? HOME_ROWS : NO_ROWS,
    surface: opened ? (
      <div className="christmas-surface" data-christmas-surface hidden={!shown} inert={!shown}>
        <Suspense fallback={null}>
          <Section active={active && shown} onBack={close} entryToken={entryToken} />
        </Suspense>
      </div>
    ) : null,
  };
}
