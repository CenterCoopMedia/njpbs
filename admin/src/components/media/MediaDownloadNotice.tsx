import { useState } from "react";
import { InlineMessage } from "../ui/Primitives";
import { MULTIPLE_DOWNLOADS_NOTE, type DownloadFailure } from "../../lib/media-download";

interface DownloadState { count: number; running: boolean; failed: readonly DownloadFailure[] }

function MediaDownloadNotice({ state }: { state: DownloadState | null }) {
  if (!state) return null;
  if (state.running) return <InlineMessage title={`Downloading ${state.count} files`}>{MULTIPLE_DOWNLOADS_NOTE}</InlineMessage>;
  if (state.count === 1) {
    const [failure] = state.failed;
    return <InlineMessage tone="error" title={`${failure.name} could not be downloaded`}>{failure.message}</InlineMessage>;
  }
  return <InlineMessage tone="error" title={`${state.failed.length} of ${state.count} files could not be downloaded`}>
    <ul>{state.failed.map((failure, index) => <li key={index}>{failure.name}: {failure.message}</li>)}</ul>
  </InlineMessage>;
}

/**
 * A media list's downloads, from an item's menu or the selection. run() takes the number of
 * files and the download; a set shows the multiple-downloads note when its download calls
 * start(), and any failures stay listed until the next download.
 */
export function useMediaDownloads() {
  const [state, setState] = useState<DownloadState | null>(null);
  async function run(count: number, download: (start: () => Promise<void>) => Promise<readonly DownloadFailure[]>) {
    setState(null);
    const failed = await download(async () => {
      if (count < 2) return;
      setState({ count, running: true, failed: [] });
      // Let the note paint before the browser's first download prompt.
      await new Promise(resolve => requestAnimationFrame(resolve));
    });
    setState(failed.length ? { count, running: false, failed } : null);
  }
  return { notice: <MediaDownloadNotice state={state} />, run };
}
