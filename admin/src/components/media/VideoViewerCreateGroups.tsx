// The clip and export tools under the player in the video viewer's Watch & details column (#1490).
// Side by side, their panel is the one place that offers a clip, and the transcript column has its
// own Transcribe. At narrow widths the Clip or transcribe group is the dock at the bottom of the
// screen: Clip opens the same tools as a sheet, and Details opens the details sheet.
import { useRef, type ReactNode } from "react";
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
  details,
}: {
  production: { actions: ReactNode; content: ReactNode; clipAction: SectionAction; transcriptAction: SectionAction };
  /** Clip opens this sheet through production.clipAction, which shows the clip tools. */
  clipSheet: Omit<SheetProps, "title" | "children">;
  /** The Details dock button, at narrow widths only. */
  details?: { open: boolean; onOpen: () => void };
}) {
  const create = useRef<HTMLElement>(null);
  useNoticeClearance(create, !clipSheet.inline);
  return (
    <>
      {clipSheet.inline ? null : (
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
            <Button aria-expanded={details.open} onClick={details.onOpen}>
              Details
            </Button>
          ) : null}
        </ActionGroup>
      )}
      <Sheet {...clipSheet} title={mediaLabels.productionGroup}>
        <ActionGroup heading={mediaLabels.productionGroup} layout="stack" className="video-viewer-production">
          <div data-viewer-keys="off">
            {production.actions}
            {production.content}
          </div>
        </ActionGroup>
      </Sheet>
    </>
  );
}
