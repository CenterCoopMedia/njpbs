import { openUploadDialog } from "../../lib/upload-dialog-store";
import { Icon } from "../ui/Icon";
import { Button } from "../ui/Primitives";
import { ControlSizingProvider } from "../../context/ControlSizingContext";
import { WorkspaceBrowseToolbar } from "../WorkspaceActions";

// The upload control for a media tab that does not already have one. Images and an
// uploadable video source keep their own controls. Every one of them opens the same upload
// dialog, which splits a mixed batch by file type.
export function WorkspaceUploadButton({ secondary = false }: { secondary?: boolean }) {
  return (
    <ControlSizingProvider size="standard">
      <WorkspaceBrowseToolbar trailing>
        <div className="media-workspace-upload">
          <Button
            aria-label="Upload media"
            className="media-workspace-upload-button"
            onClick={() => openUploadDialog()}
            title="Upload images, PDFs, WAV audio, or videos"
            variant={secondary ? "secondary" : "primary"}
          >
            <Icon name="upload" />
            <span className="button-compact-label">Upload</span>
          </Button>
        </div>
      </WorkspaceBrowseToolbar>
    </ControlSizingProvider>
  );
}
