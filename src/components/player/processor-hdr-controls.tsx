import type { ComponentType } from "react";
import { useT } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import { configureDevices, useDevices } from "@/lib/devices/network";
import { preferencePatch } from "@/lib/devices/preferences";

export function ProcessorHdrControls({
  Toggle,
}: {
  Toggle: ComponentType<{ label: string; value: boolean; change: (on: boolean) => void }>;
}) {
  const t = useT();
  const { settings, update } = useSettings();
  const { options: o } = useDevices();
  return (
    <>
      <Toggle
        label="HDR10"
        value={o.hdr && !settings.playerHdrToSdr}
        change={(hdr) => {
          configureDevices({ hdr });
          update({ playerHdrToSdr: !hdr });
        }}
      />
      <Toggle
        label={t("Boost SDR to HDR")}
        value={settings.mpvTweaks?.["inverse-tone-mapping"] === "yes"}
        change={(on) => {
          if (on) configureDevices({ hdr: true });
          update({
            ...preferencePatch(settings, "inverse-tone-mapping", on),
            ...(on ? { playerHdrToSdr: false } : {}),
          });
        }}
      />
      <Toggle
        label={t("RTX Video HDR")}
        value={!!settings.playerRtxHdr && o.hdr && !settings.playerHdrToSdr}
        change={(on) => {
          if (on) configureDevices({ hdr: true });
          update({ playerRtxHdr: on, ...(on ? { playerHdrToSdr: false } : {}) });
        }}
      />
      <Toggle
        label={t("RTX Video Super Resolution")}
        value={!!settings.playerRtxVsr}
        change={(on) => update({ playerRtxVsr: on })}
      />
    </>
  );
}
