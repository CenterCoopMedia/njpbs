import { useEffect, useRef } from "react";
import { loadPageFile } from "./page-file-load";
import { uploadSession } from "./upload-batch-store";
import { recoverUploads, releaseKeptUploads } from "./upload-file-store";

/** Brings back the account's files that did not upload before a reload, a crash or an ended session. */
export function useUploadRecovery(uid: string, getIdToken?: () => Promise<string>) {
  const token = useRef(getIdToken);
  token.current = getIdToken;
  const canSend = Boolean(getIdToken);
  useEffect(() => {
    if (!canSend) return;
    const session = uploadSession();
    // A remount asks again and finds nothing new, so the first answer always goes to the list.
    void recoverUploads(uid).then(async (recovered) => {
      if (recovered.length === 0) return;
      // The sender uses media code, which the shell loads only when there is something to send.
      const sender = await loadPageFile(() => import("./library-upload")).catch(() => null);
      if (uploadSession() !== session) return;
      if (!sender) {
        // The files stay in the browser, and the next page load asks for them again.
        releaseKeptUploads();
        return;
      }
      sender.restoreUploads(recovered, () => token.current!());
    });
  }, [uid, canSend]);
}
