import { useState } from "react";
import {
  datasetDownloadBeforeUse,
  datasetReleaseDownloadable,
  type DatasetRecord,
} from "../../../packages/content-core/src/datasets";
import { DATASET_DOWNLOAD_PREFIX } from "../../../packages/content-core/src/dataset-downloads";
import type { DatasetApi } from "../lib/datasets";
import { publicSiteUrl } from "../lib/dev-origins";
import { Button } from "./ui/Primitives";

/** Why the approved release has no public download, in the words of the fields in this editor. */
const DENIED = "Export rights are denied, so the latest approved release has no public download.";
const UNUSED =
  "The public download opens when a public page uses this dataset. To open it now, set Export rights to allowed, fill in the license, then approve the change.";

/** The public CSV and JSON addresses of one dataset, or the reason it has none (#1741). */
export function DatasetDownloads({ api, record, used }: { api: DatasetApi; record: DatasetRecord; used: boolean }) {
  const [reason, setReason] = useState("");
  const [state, setState] = useState<"unread" | "reading" | "failed" | "open" | "closed">("unread");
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
      const denied = !datasetReleaseDownloadable(release.reuse);
      setReason(denied ? DENIED : UNUSED);
      setState(!denied && (used || datasetDownloadBeforeUse(release.reuse)) ? "open" : "closed");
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
