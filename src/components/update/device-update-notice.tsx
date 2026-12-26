import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowUpCircle } from "lucide-react";
import { useT } from "@/lib/i18n";
import { useView } from "@/lib/view";
import { useBigPicture } from "@/lib/big-picture";
import { isContextReview } from "@/lib/context-review";
import { deviceUpdates } from "@/lib/updater/device-updates";

export function DeviceUpdateNotice() {
  const t = useT();
  const { player, picker } = useView();
  const { active: bigPicture } = useBigPicture();
  const { notice } = useSyncExternalStore(
    deviceUpdates.subscribe,
    deviceUpdates.snapshot,
    deviceUpdates.snapshot,
  );
  const [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    if (import.meta.env.DEV || isContextReview()) return;
    const check = () => {
      if (!document.hidden && !document.getElementById("harbor-boot"))
        void deviceUpdates.check(false);
    };
    const resume = () => {
      setVisible(!document.hidden);
      check();
    };
    let startup: number;
    const afterBoot = () => {
      if (document.getElementById("harbor-boot")) startup = window.setTimeout(afterBoot, 1000);
      else check();
    };
    startup = window.setTimeout(afterBoot, 5000);
    const timer = window.setInterval(check, 60_000);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearTimeout(startup);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);
  const show = notice && visible && !player && !picker;
  useEffect(() => {
    if (!show) return;
    const timer = window.setTimeout(deviceUpdates.hideNotice, 12000);
    return () => window.clearTimeout(timer);
  }, [show, notice]);
  if (!show) return null;
  // Mount inside Big Picture to inherit its live edge margin and remote hint height.
  const root = bigPicture ? document.querySelector("[data-bp-root]") : null;
  return createPortal(
    <div
      role="status"
      data-device-update-notice
      className={`pointer-events-none fixed z-[2147483646] flex max-w-[65vw] items-center gap-4 rounded-2xl border border-accent/30 bg-elevated px-6 py-4 text-ink shadow-xl ${
        bigPicture
          ? "right-[max(20px,calc(var(--bp-safe-x,2vw)+12px))] bottom-[calc(var(--bp-hint-h,8vh)+12px)]"
          : "right-5 bottom-5"
      }`}
    >
      <ArrowUpCircle size={32} className="text-accent" />
      <div>
        <div className="text-[clamp(18px,2.2vh,26px)] font-bold">
          {t("Harbor {version} available", { version: notice })}
        </div>
        <div className="text-[clamp(15px,1.8vh,20px)] text-ink-muted">
          {t("Settings")} → {t("Updates")}
        </div>
      </div>
    </div>,
    root ?? document.body,
  );
}
