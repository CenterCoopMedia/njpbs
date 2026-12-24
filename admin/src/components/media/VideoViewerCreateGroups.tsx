// The clip and export tools under the player in the video viewer's Watch & details column (#1490).
// Side by side, one button opens the tools in place, beside View, which holds the player size and
// the wide column. At narrow widths the group is the dock at the bottom of the screen: Clip opens
// the same tools as a sheet, and Details and Comments open the details sheet at that part.
// The tools stay mounted while they are closed, so a range or a running export is never lost.
import { useId, useRef, type ReactNode } from "react";
import { mediaLabels } from "../../lib/media-labels";
import { useNoticeClearance } from "../../lib/notice-clearance";
import { ActionGroup } from "../ui/ActionGroup";
import { Button } from "../ui/Primitives";
import { Sheet, type SheetProps } from "../ui/Sheet";

interface SectionAction {
  onSelect: () => void;
  expanded: boolean;
  controls: string;
}

export function VideoViewerCreateGroups({
  production,
  clipSheet,
  tools,
  warning,
  view,
  details,
}: {
  production: { actions: ReactNode; content: ReactNode; clipAction: SectionAction; transcriptAction: SectionAction };
  /** Clip opens this sheet through production.clipAction, which shows the clip tools. */
  clipSheet: Omit<SheetProps, "title" | "children">;
  /** Whether the tools show in place while the columns sit side by side. */
  tools: { open: boolean; onToggle: () => void };
  /** What a person must know about the file while the tools are closed, such as its frame rate. */
  warning?: string;
  /** The View button, side by side only. */
  view?: ReactNode;
  /** The Details and Comments dock buttons, at narrow widths only. */
  details?: {
    open: "details" | "comments" | null;
    commentsLabel: string;
    onOpen: (part: "details" | "comments") => void;
  };
}) {
  const toolsId = useId();
  const create = useRef<HTMLElement>(null);
  useNoticeClearance(create, !clipSheet.inline);
  return (
    <>
      {clipSheet.inline ? (
        <div className="video-viewer-tools-row">
          <Button aria-controls={toolsId} aria-expanded={tools.open} onClick={tools.onToggle} variant="secondary">
            {mediaLabels.productionGroup}
          </Button>
          {warning ? <span className="video-viewer-tools-warning">{warning}</span> : null}
          {view}
        </div>
      ) : (
        <ActionGroup heading={mediaLabels.clipGroup} className="video-viewer-create" sectionRef={create}>
          <Button
            aria-controls={production.clipAction.controls}
            aria-expanded={clipSheet.open}
            onClick={production.clipAction.onSelect}
          >
            Clip
          </Button>
          <Button aria-controls={production.transcriptAction.controls} onClick={production.transcriptAction.onSelect}>
            Transcribe
          </Button>
          {details ? (
            <>
              <Button aria-expanded={details.open === "details"} onClick={() => details.onOpen("details")}>
                Details
              </Button>
              {/* Last, so its count can load without moving another button. */}
              <Button aria-expanded={details.open === "comments"} onClick={() => details.onOpen("comments")}>
                {details.commentsLabel}
              </Button>
            </>
          ) : null}
        </ActionGroup>
      )}
      <Sheet {...clipSheet} title={mediaLabels.productionGroup}>
        <div hidden={clipSheet.inline && !tools.open} id={toolsId}>
          <ActionGroup heading={mediaLabels.productionGroup} layout="stack" className="video-viewer-production">
            <div data-viewer-keys="off">
              {production.actions}
              {production.content}
            </div>
          </ActionGroup>
        </div>
      </Sheet>
    </>
  );
}
