import { useEffect, useRef, useState } from "react";
import {
  listImageFileHistory,
  type EarlierMediaFile,
  type ImageFileUse,
  type MediaAssetSummary,
} from "../../lib/functions";
import { InspectorSection } from "../ui/Inspector";
import { Button, InlineMessage } from "../ui/Primitives";
import type { AudioToken } from "./AudioMedia";
import { FileHistoryList } from "./FileHistoryList";
import type { LoadMediaUsage } from "./MediaUsageCheck";
import { UseEarlierFileDialog } from "./UseEarlierFileDialog";
import "./ImageFileHistorySection.css";

const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" });

interface ImageFileHistoryProps {
  asset: MediaAssetSummary;
  getIdToken: AudioToken;
  /** Puts a file back into use. Omitted, the list only opens files. */
  onUse?: (file: EarlierMediaFile) => Promise<void>;
  onReload: () => void;
  loadUsage?: LoadMediaUsage;
  /** True while other changes to this image are open or being saved. */
  disabled: boolean;
}

function ImageFileHistory({ asset, getIdToken, onUse, onReload, loadUsage, disabled }: ImageFileHistoryProps) {
  const region = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [files, setFiles] = useState<ImageFileUse[] | "loading" | "failed">("loading");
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
        const result = await listImageFileHistory(await getIdToken(), asset.id, controller.signal);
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
      className="image-file-history"
      role="region"
      aria-label="Files of this image"
      aria-busy={files === "loading" || (Array.isArray(files) && !current)}
      tabIndex={0}
    >
      {files === "loading" ? (
        <p>Loading the file history…</p>
      ) : files === "failed" ? (
        <InlineMessage tone="error">
          <span>The file history could not be loaded.</span>
          <Button size="compact" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </Button>
        </InlineMessage>
      ) : (
        <FileHistoryList
          periods={files.map((file, index) => ({
            ...file,
            name: file.name ?? "Unnamed file",
            key: `${file.from}-${index}`,
            kind: "file",
          }))}
          icon="image"
          extra={(_, index) => {
            const { name, url, to, usedAgain, keptUntil, reusable } = files[index];
            if (!to) return null;
            if (usedAgain) return { note: "Used again later" };
            if (!url || !keptUntil) return { note: "No longer kept" };
            return {
              note: `Kept until ${day.format(new Date(keptUntil))}`,
              action:
                onUse && name && reusable ? (
                  <Button
                    size="compact"
                    aria-label={`Use ${name} again`}
                    disabled={disabled || !current}
                    onClick={(event) => {
                      opener.current = event.currentTarget;
                      setChosen({ name, url });
                    }}
                  >
                    Use again
                  </Button>
                ) : null,
            };
          }}
        />
      )}
      {chosen && onUse ? (
        <UseEarlierFileDialog
          assetName={asset.name}
          file={chosen}
          onUse={onUse}
          onReload={onReload}
          loadUsage={loadUsage}
          onClose={(used) => {
            // The row loses its button when its file is in use again, so focus goes to the list itself.
            focusNext.current = used ? region.current : opener.current;
            setChosen(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** Lists every file an image has shown. A file that is still stored can go back into use (#396). */
export function ImageFileHistorySection(props: ImageFileHistoryProps) {
  return (
    // The list loads with the panel, so it has its final height when a person opens the section.
    <InspectorSection id="media-earlier-files" title="File history" defaultOpen={false}>
      <ImageFileHistory {...props} />
    </InspectorSection>
  );
}
