import type { ReactNode } from "react";
import type { FilePeriod } from "../../lib/file-history";
import { formatMediaBytes } from "../../lib/media-display";
import { Icon, type IconName } from "../ui/Icon";

const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" });
const show = (value: string) => day.format(new Date(value));

function periodTime({ from, to }: FilePeriod) {
  if (!to) return from ? `In use since ${show(from)}` : "In use";
  if (!from) return `In use until ${show(to)}`;
  return show(from) === show(to) ? `In use on ${show(from)}` : `In use ${show(from)} to ${show(to)}`;
}

/** One row for each file an item has had, newest first (#396). */
export function FileHistoryList({
  periods,
  icon,
  extra,
}: {
  periods: FilePeriod[];
  icon: IconName;
  /** What staff can still do with a file, and until when. */
  extra?: (period: FilePeriod, index: number) => { note: string; action?: ReactNode } | null;
}) {
  return (
    <ol className="layout-records">
      {periods.map((period, index) => {
        const more = extra?.(period, index);
        const name =
          period.kind === "viewing_copy"
            ? period.restored
              ? "Viewing copy"
              : "New viewing copy"
            : (period.name ?? "First file");
        return (
          <li key={period.key} className="layout-record">
            <span className="layout-record-mark" aria-hidden="true">
              {period.url && icon === "image" ? <img src={period.url} alt="" loading="lazy" /> : <Icon name={icon} />}
            </span>
            <div className="layout-record-facts">
              <strong>
                {period.url ? (
                  <a href={period.url} target="_blank" rel="noreferrer">
                    {name}
                    <span className="sr-only">, opens in a new tab</span>
                  </a>
                ) : (
                  name
                )}
              </strong>
              <span>
                {periodTime(period)}
                {period.sizeBytes ? ` · ${formatMediaBytes(period.sizeBytes).replace(" ", "\u00a0")}` : ""}
              </span>
              {period.by ? (
                <span>
                  {period.restored ? "Restored by" : period.kind === "viewing_copy" ? "Made by" : "Added by"}{" "}
                  {period.by}
                </span>
              ) : null}
              {more ? <span>{more.note}</span> : null}
            </div>
            {more?.action ? <div className="layout-record-actions">{more.action}</div> : null}
          </li>
        );
      })}
    </ol>
  );
}
