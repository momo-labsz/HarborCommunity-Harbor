import { useMemo } from "react";
import type { Meta } from "@/lib/cinemeta";
import { adventDoorsOpen, CHRISTMAS_ADVENT } from "@/lib/christmas";
import { useT, useUiLanguage } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import { ChristmasImage } from "./christmas-image";
import "./christmas-advent.css";

/** A door per December day up to the 24th; a door stays shut until its day comes. */
export function ChristmasAdvent({ date, onOpen }: { date: Date; onOpen: (meta: Meta) => void }) {
  const t = useT();
  const language = useUiLanguage();
  const { settings } = useSettings();
  const open = adventDoorsOpen(date);
  const today = date.getDate();
  const dayLabel = useMemo(
    () => new Intl.DateTimeFormat(language, { day: "numeric", month: "long" }),
    [language],
  );

  return (
    <section className="christmas-advent" aria-label={t("christmas.advent.title")}>
      <div className="christmas-advent-head">
        <h3
          className="font-medium tracking-tight text-ink"
          style={{ fontSize: `${Math.round(17 * settings.rowTitleScale)}px` }}
        >
          {t("christmas.advent.title")}
        </h3>
        <p>{t("christmas.advent.subtitle")}</p>
      </div>
      <ol className="christmas-advent-grid">
        {CHRISTMAS_ADVENT.map((meta, index) => {
          const day = index + 1;
          if (day > open) {
            const opens = t("christmas.advent.locked", {
              date: dayLabel.format(new Date(date.getFullYear(), 11, day)),
            });
            return (
              <li key={meta.id}>
                <span className="christmas-door" role="img" aria-label={opens} title={opens}>
                  <span className="christmas-door-number" aria-hidden="true">
                    {day}
                  </span>
                </span>
              </li>
            );
          }
          return (
            <li key={meta.id}>
              <button
                type="button"
                className="christmas-door is-open"
                data-today={day === today ? "" : undefined}
                aria-current={day === today ? "date" : undefined}
                onClick={() => onOpen(meta)}
                aria-label={t("christmas.advent.door", { day, name: meta.name })}
                title={meta.name}
              >
                {/* The poster covers the name; the name is what is left when it cannot be loaded. */}
                <span className="christmas-door-name" aria-hidden="true">
                  {meta.name}
                </span>
                {meta.poster && <ChristmasImage src={meta.poster} lazy />}
                <span className="christmas-door-day" aria-hidden="true">
                  {day}
                </span>
                {day === today && (
                  <span className="christmas-door-today">{t("christmas.advent.today")}</span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
