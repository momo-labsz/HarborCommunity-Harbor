import "./lib/random-uuid";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MobileOnboard } from "@/views/mobile/onboard/mobile-onboard";
import { useT } from "@/lib/i18n";
import "@/index.css";

function PhoneSetup() {
  const t = useT();
  const [done, setDone] = useState(false);
  return done ? (
    <main className="grid min-h-dvh place-items-center bg-canvas text-ink">{t("Done")}</main>
  ) : (
    <MobileOnboard setupOnly onExit={() => setDone(true)} />
  );
}

createRoot(document.getElementById("root")!).render(<PhoneSetup />);
