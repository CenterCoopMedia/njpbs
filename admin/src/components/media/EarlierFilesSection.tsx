import { useEffect, useRef, useState } from "react";
import { listEarlierMediaFiles, type EarlierMediaFile, type MediaAssetSummary } from "../../lib/functions";
import { formatMediaBytes } from "../../lib/media-display";
import { InspectorSection } from "../ui/Inspector";
import { Button, InlineMessage } from "../ui/Primitives";
import type { AudioToken } from "./AudioMedia";
import { UseEarlierFileDialog } from "./UseEarlierFileDialog";
import "./MediaUsageSection.css";

const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" });

interface EarlierFilesProps {
  asset: MediaAssetSummary;
  getIdToken: AudioToken;
  /** Puts a file back into use. Omitted, the list only opens files. */
  onUse?: (file: EarlierMediaFile) => Promise<void>;
  onReload: () => void;
  /** True while other changes to this image are open or being saved. */
  disabled: boolean;
}

function EarlierFiles({ asset, getIdToken, onUse, onReload, disabled }: EarlierFilesProps) {
  const region = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [files, setFiles] = useState<EarlierMediaFile[] | "loading" | "failed">("loading");
  // The replacement the shown list belongs to. A file can come back, so its address is not enough.
  // After a change the old list stays until the new one arrives.
  const [listedFor, setListedFor] = useState<string | null>(null);
  const [chosen, setChosen] = useState<EarlierMediaFile | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const focusNext = useRef<HTMLElement | null>(null);
  const replacement = `${asset.url} ${asset.fileReplacedAt}`;
  const current = listedFor === replacement;
  // The page behind an open dialog cannot take focus, so focus moves after the dialog is gone.
  useEffect(() => {
    if (chosen) return;
    focusNext.current?.focus();
    focusNext.current = null;
  }, [chosen]);
  useEffect(() => {
    const controller = new AbortController();
    setFiles((previous) => (Array.isArray(previous) ? previous : "loading"));
    void (async () => {
      try {
        const result = await listEarlierMediaFiles(await getIdToken(), asset.id, controller.signal);
        if (controller.signal.aborted) return;
        setFiles(result.files);
        setListedFor(replacement);
      } catch {
        if (!controller.signal.aborted) setFiles("failed");
      }
    })();
    return () => controller.abort();
    // The token reader may be a new function on each render. The list belongs to the asset's file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id, replacement, attempt]);

  return (
    <div
      ref={region}
      className="media-usage-list media-earlier-files"
      role="region"
      aria-label="Earlier files of this image"
      aria-busy={files === "loading" || (Array.isArray(files) && !current)}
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
              {onUse && file.name ? (
                <Button
                  size="compact"
                  aria-label={`Use ${file.name} again`}
                  disabled={disabled || !current}
                  onClick={(event) => {
                    opener.current = event.currentTarget;
                    setChosen(file);
                  }}
                >
                  Use again
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {chosen && onUse ? (
        <UseEarlierFileDialog
          assetName={asset.name}
          file={chosen}
          onUse={onUse}
          onReload={onReload}
          onClose={(used) => {
            // The row of a file in use again leaves the list, so focus goes to the list itself.
            focusNext.current = used ? region.current : opener.current;
            setChosen(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** Lists the files an image had before its current one, while they are still stored (#396). */
export function EarlierFilesSection(props: EarlierFilesProps) {
  return (
    // The list loads with the panel, so it has its final height when a person opens the section.
    <InspectorSection id="media-earlier-files" title="Earlier files" defaultOpen={false}>
      <EarlierFiles {...props} />
    </InspectorSection>
  );
}
