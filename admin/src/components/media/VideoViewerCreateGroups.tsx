// The Create groups at the top of the video viewer's Watch & details column (#1490, PR 4).
// Clip and Transcribe sit under one visible heading so they never read as part of the details
// below. The production tools follow under their own heading. Delete stays last in the details,
// after the Save group, so nothing here may sit below it.
import type { ReactNode } from "react";
import { mediaLabels } from "../../lib/media-labels";
import { ActionGroup } from "../ui/ActionGroup";
import { Button } from "../ui/Primitives";

interface SectionAction {
  onSelect: () => void;
  expanded: boolean;
  controls: string;
}

export function VideoViewerCreateGroups({
  production,
}: {
  production: { actions: ReactNode; content: ReactNode; clipAction: SectionAction; transcriptAction: SectionAction };
}) {
  return (
    <>
      <ActionGroup heading={mediaLabels.clipGroup} className="video-viewer-create">
        <Button
          aria-controls={production.clipAction.controls}
          aria-expanded={production.clipAction.expanded}
          onClick={production.clipAction.onSelect}
        >
          Clip
        </Button>
        <Button aria-controls={production.transcriptAction.controls} onClick={production.transcriptAction.onSelect}>
          Transcribe
        </Button>
      </ActionGroup>
      <ActionGroup heading={mediaLabels.productionGroup} layout="stack" className="video-viewer-production">
        <div data-viewer-keys="off">
          {production.actions}
          {production.content}
        </div>
      </ActionGroup>
    </>
  );
}
