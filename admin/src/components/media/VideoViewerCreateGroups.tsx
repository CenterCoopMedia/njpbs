// The Create groups at the top of the video viewer's Watch & details column (#1490, PR 4).
// Clip and Transcribe sit under one visible heading so they never read as part of the details
// below. The production tools follow under their own heading. Delete stays last in the details,
// after the Save group, so nothing here may sit below it.
// At narrow widths (PR 7) the Clip or transcribe group is the dock at the bottom of the screen:
// Clip opens the production tools as a sheet, and Details opens the details sheet.
import type { ReactNode } from "react";
import { mediaLabels } from "../../lib/media-labels";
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
  const sheets = !clipSheet.inline;
  return (
    <>
      <ActionGroup heading={mediaLabels.clipGroup} className="video-viewer-create">
        <Button
          aria-controls={production.clipAction.controls}
          aria-expanded={sheets ? clipSheet.open : production.clipAction.expanded}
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
