import { useEffect, useState } from "react";
import { listEarlierMediaFiles, type EarlierMediaFile } from "../../lib/functions";
import { formatMediaBytes } from "../../lib/media-display";
import { InspectorSection } from "../ui/Inspector";
import { Button, InlineMessage } from "../ui/Primitives";
import type { AudioToken } from "./AudioMedia";
import "./MediaUsageSection.css";

const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" });

function EarlierFiles({ assetId, getIdToken }: { assetId: string; getIdToken: AudioToken }) {
  const [attempt, setAttempt] = useState(0);
  const [files, setFiles] = useState<EarlierMediaFile[] | "loading" | "failed">("loading");
  useEffect(() => {
    const controller = new AbortController();
    setFiles("loading");
    void (async () => {
      try {
        const result = await listEarlierMediaFiles(await getIdToken(), assetId, controller.signal);
        if (!controller.signal.aborted) setFiles(result.files);
      } catch {
        if (!controller.signal.aborted) setFiles("failed");
      }
    })();
    return () => controller.abort();
    // The token reader may be a new function on each render. The list belongs to the asset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetId, attempt]);

  return (
    <div
      className="media-usage-list media-earlier-files"
      role="region"
      aria-label="Earlier files of this image"
      aria-busy={files === "loading"}
      tabIndex={0}
    >
      {files === "loading" ? (
        <p>Loading earlier files…</p>
      ) : files === "failed" ? (
        <InlineMessage tone="error">
          <span>The earlier files could not be loaded.</span>
          <Button size="compact" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </Button>
        </InlineMessage>
      ) : files.length === 0 ? (
        <p>No earlier file is left. Boardwalk keeps a replaced file for 30 days.</p>
      ) : (
        <ul>
          {files.map((file) => (
            <li key={file.url}>
              <a href={file.url} target="_blank" rel="noreferrer">
                {file.name ?? "Earlier file"}
                <span className="sr-only">, opens in a new tab</span>
              </a>
              <small>
                Replaced {day.format(new Date(file.replacedAt))}
                {file.sizeBytes ? ` · ${formatMediaBytes(file.sizeBytes)}` : ""}
              </small>
              <small>Kept until {day.format(new Date(file.keptUntil))}</small>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Lists the files an image had before its current one, while they are still stored (#396). */
export function EarlierFilesSection(props: { assetId: string; getIdToken: AudioToken }) {
  return (
    // The list loads with the panel, so it has its final height when a person opens the section.
    <InspectorSection id="media-earlier-files" title="Earlier files" defaultOpen={false}>
      <EarlierFiles {...props} />
    </InspectorSection>
  );
}
