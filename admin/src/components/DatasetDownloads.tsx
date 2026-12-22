import { useState } from "react";
import { datasetReleaseDownloadable, type DatasetRecord } from "../../../packages/content-core/src/datasets";
import { DATASET_DOWNLOAD_PREFIX } from "../../../packages/content-core/src/dataset-downloads";
import type { DatasetApi } from "../lib/datasets";
import { publicSiteUrl } from "../lib/dev-origins";
import { Button } from "./ui/Primitives";

/** Names what keeps the approved release private, in the words of the fields in this editor. */
function missing({ exports, license }: { exports: string; license?: string }): string {
  const steps = [
    ...(exports === "allowed" ? [] : ["set Export rights to allowed"]),
    ...(license?.trim() ? [] : ["fill in Public download license"]),
  ];
  return `The latest approved release has no public download. To offer one, ${steps.join(" and ")}, then approve the change.`;
}

/** The public CSV and JSON addresses of one dataset, or the reason it has none (#1741). */
export function DatasetDownloads({ api, record }: { api: DatasetApi; record: DatasetRecord }) {
  const [state, setState] = useState<"unread" | "reading" | "failed" | "open" | "closed">("unread");
  const [reason, setReason] = useState("");
  const [copied, setCopied] = useState("");
  const releaseId = record.approvedReleaseId;
  const blocked = record.archived
    ? "An archived dataset has no public download."
    : releaseId
      ? ""
      : "This dataset has no approved release, so it has no public download.";
  async function read() {
    if (!releaseId || blocked || (state !== "unread" && state !== "failed")) return;
    setState("reading");
    try {
      const { release } = await api.release(record.id, releaseId);
      const downloadable = datasetReleaseDownloadable(release.reuse);
      if (!downloadable) setReason(missing(release.reuse));
      setState(downloadable ? "open" : "closed");
    } catch {
      setState("failed");
    }
  }
  async function copy(format: string, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(`${format} address copied.`);
    } catch {
      setCopied("The address was not copied. Select it and copy it.");
    }
  }
  return (
    <details className="dataset-downloads" onToggle={(event) => event.currentTarget.open && void read()}>
      <summary>Public downloads</summary>
      <div className="dataset-downloads-body">
        {blocked ? <p>{blocked}</p> : null}
        {!blocked && (state === "unread" || state === "reading") ? (
          <p role="status">Checking the approved release…</p>
        ) : null}
        {!blocked && state === "failed" ? (
          <>
            <p role="alert">The approved release could not be read.</p>
            <Button onClick={() => void read()}>Try again</Button>
          </>
        ) : null}
        {!blocked && state === "open" ? (
          <>
            <p>
              These addresses always give the latest approved release. A new approval can take a minute or two to show.
            </p>
            <ul>
              {(["csv", "json"] as const).map((format) => {
                const url = publicSiteUrl(`${DATASET_DOWNLOAD_PREFIX}${record.id}/latest.${format}`);
                const name = format.toUpperCase();
                return (
                  <li key={format}>
                    <span>{name}</span>
                    <a href={url} target="_blank" rel="noreferrer">
                      {url}
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                    <Button aria-label={`Copy ${name} address`} onClick={() => void copy(name, url)}>
                      Copy
                    </Button>
                  </li>
                );
              })}
            </ul>
            <p role="status">{copied}</p>
          </>
        ) : null}
        {!blocked && state === "closed" ? <p>{reason}</p> : null}
      </div>
    </details>
  );
}
