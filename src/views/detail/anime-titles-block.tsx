import { Fragment } from "react";
import type { AnilistMediaDetails } from "@/lib/anilist/media-details";
import { useT } from "@/lib/i18n";

type TitleRow = { label: string; values: string[]; muted?: boolean };

function isNew(value: string | undefined, primary: string, seen: Set<string>): value is string {
  if (!value) return false;
  const key = value.trim().toLowerCase();
  if (!key || key === primary) return false;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

export function AnimeTitlesBlock({
  details,
  primaryTitle,
}: {
  details: AnilistMediaDetails;
  primaryTitle: string;
}) {
  const t = useT();
  const primary = primaryTitle.trim().toLowerCase();
  const seen = new Set<string>();
  const rows: TitleRow[] = [];
  if (isNew(details.nativeTitle, primary, seen)) {
    rows.push({ label: t("Native Title"), values: [details.nativeTitle], muted: true });
  }
  if (isNew(details.romajiTitle, primary, seen)) {
    rows.push({ label: t("Romaji"), values: [details.romajiTitle] });
  }
  if (isNew(details.englishTitle, primary, seen)) {
    rows.push({ label: t("English"), values: [details.englishTitle] });
  }
  if (details.synonyms.length) {
    rows.push({ label: t("Also Known As"), values: details.synonyms.slice(0, 4) });
  }

  if (rows.length === 0) return null;

  return (
    <div className="flex flex-col gap-3">
      {rows.map((row) => (
        <div key={row.label} className="flex flex-col gap-1">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-subtle">
            {row.label}
          </span>
          <span className={row.muted ? "text-[13.5px] text-ink-muted" : "text-[13.5px] text-ink"}>
            {row.values.map((value, index) => (
              <Fragment key={`${index}:${value}`}>
                {index > 0 && <span aria-hidden>{" • "}</span>}
                {/* Harbor's text cannot be selected by default; these names are what people copy. */}
                <span className="cursor-text select-text">{value}</span>
              </Fragment>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}
