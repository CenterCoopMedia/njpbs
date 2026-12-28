import { useRef, useState } from "react";
import { InlineMessage } from "../ui/Primitives";
import { MULTIPLE_DOWNLOADS_NOTE, type DownloadFailure, type ReportDownloadFailure } from "../../lib/media-download";

interface DownloadState {
  count: number;
  running: boolean;
  failed: readonly DownloadFailure[];
}

// Focus stays on the control that started the set, so the note is announced from a status
// region that is always mounted; a region inserted with its text is not reliably read.
function MediaDownloadNotice({ state }: { state: DownloadState | null }) {
  const running = Boolean(state?.running && state.count > 1);
  return (
    <>
      <p className="sr-only" role="status">
        {running ? `Downloading ${state!.count} files. ${MULTIPLE_DOWNLOADS_NOTE}` : ""}
      </p>
      <VisibleNotice state={state} />
    </>
  );
}

function VisibleNotice({ state }: { state: DownloadState | null }) {
  if (!state) return null;
  if (state.running)
    return state.count > 1 ? (
      <InlineMessage title={`Downloading ${state.count} files`}>{MULTIPLE_DOWNLOADS_NOTE}</InlineMessage>
    ) : null;
  if (!state.failed.length) return null;
  if (state.count === 1) {
    const [failure] = state.failed;
    return (
      <InlineMessage tone="error" title={`${failure.name} could not be downloaded`}>
        {failure.message}
      </InlineMessage>
    );
  }
  return (
    <InlineMessage tone="error" title={`${state.failed.length} of ${state.count} files could not be downloaded`}>
      <ul>
        {state.failed.map((failure, index) => (
          <li key={index}>
            {failure.name}: {failure.message}
          </li>
        ))}
      </ul>
    </InlineMessage>
  );
}

/**
 * A media list's downloads, from an item's menu or the selection. run() takes the number of
 * files and the download; a set shows the multiple-downloads note when its download calls
 * start(). Downloads that overlap share one tally, so a later one never clears an earlier
 * one's failures; the tally starts over with the next download after all have finished. A storage
 * error can arrive after that, so it then joins the newer tally as one more file. report() adds a
 * failure from an item view that has closed, so that the list behind it says so.
 */
export function useMediaDownloads() {
  const tally = useRef({ active: 0, count: 0, started: false, failed: [] as DownloadFailure[] });
  const [state, setState] = useState<DownloadState | null>(null);
  function show() {
    const { active, count, started, failed } = tally.current;
    setState({ count, running: active > 0 && started, failed: [...failed] });
  }
  function addFailure(failure: DownloadFailure, counted: boolean) {
    if (!counted) {
      const { active, failed } = tally.current;
      if (active === 0 && !failed.length) tally.current = { active: 0, count: 0, started: false, failed: [] };
      tally.current.count += 1;
    }
    tally.current.failed.push(failure);
    show();
  }
  const report: ReportDownloadFailure = (failure) => addFailure(failure, false);
  async function run(
    count: number,
    download: (start: () => Promise<void>, report: ReportDownloadFailure) => Promise<readonly DownloadFailure[]>,
  ) {
    if (tally.current.active === 0) tally.current = { active: 0, count: 0, started: false, failed: [] };
    const own = tally.current;
    tally.current.active += 1;
    tally.current.count += count;
    show();
    try {
      const failed = await download(
        async () => {
          tally.current.started = true;
          show();
          // Let the note paint before the browser's first download prompt.
          await new Promise((resolve) => requestAnimationFrame(resolve));
        },
        (failure) => addFailure(failure, tally.current === own),
      );
      tally.current.failed.push(...failed);
    } finally {
      tally.current.active -= 1;
      show();
    }
  }
  return { notice: <MediaDownloadNotice state={state} />, run, report };
}
