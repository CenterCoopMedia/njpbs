import { lazy, Suspense, useSyncExternalStore } from "react";
import { loadPageFile } from "../../lib/page-file-load";
import { closeUploadDialog, subscribeUploadDialog, uploadDialogRequest } from "../../lib/upload-dialog-store";
import { useShell } from "../../routes/ShellContext";
import { PageFileBoundary } from "../PageFileRecovery";
import { Button, InlineMessage } from "../ui/Primitives";

// The upload dialog uses video transfer code, which shares chunks with Media and the editor, so the
// shell loads it only when something opens it. The shell owns it, so it stays open across a move.
const UploadDialog = lazy(() => loadPageFile(() => import("./UploadDialog")));

export function ShellUploadDialog() {
  const request = useSyncExternalStore(subscribeUploadDialog, uploadDialogRequest);
  const Dialog = useShell().uploadDialog ?? UploadDialog;
  if (!request) return null;
  return (
    <PageFileBoundary
      automaticReload={false}
      fallback={() => (
        <InlineMessage tone="error" title="Uploads could not open">
          Reload Boardwalk, then choose the files again. <Button onClick={closeUploadDialog}>Dismiss</Button>
        </InlineMessage>
      )}
    >
      <Suspense fallback={null}>
        <Dialog request={request} />
      </Suspense>
    </PageFileBoundary>
  );
}
