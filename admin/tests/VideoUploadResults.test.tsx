import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VideoUploadPanel } from "../src/components/VideoUploadPanel";
import { useRecordVideoUpload, VideoUploadResults } from "../src/components/media/VideoUploadResults";
import { startVideoUpload, transferVideo } from "../src/lib/source-media-upload";
import { resetUploadRouter, routeChosenFiles } from "../src/lib/upload-router";
import { installTestLockManager } from "./helpers/web-locks";
vi.mock("../src/lib/source-media-upload", () => ({
  UploadFileMismatchError: class extends Error {}, VideoUploadValidationError: class extends Error {},
  startVideoUpload: vi.fn(), transferVideo: vi.fn(), cancelVideoUpload: vi.fn(),
}));
type Asset = Awaited<ReturnType<typeof transferVideo>>;
const session = { sessionId: "session", assetId: "asset", partSize: 4, totalParts: 1, expiresAt: "2026-09-15T00:00:00Z", version: 1 };
const failed = { id: "asset-failed", sourceId: "video-library", name: "Night drive", viewingCopy: { state: "failed" } } as Asset;
const ready = { id: "asset-ready", sourceId: "video-library", name: "Storm footage", viewingCopy: { state: "ready" } } as Asset;
const FAILED_TEXT = "Viewing copy failed. Open the video to check options for the original.";

function Location() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname}{location.search}</p>;
}
function Workspace({ panel }: { panel: boolean }) {
  return <MemoryRouter initialEntries={["/media/videos"]}>
    <VideoUploadResults userId="staff" getIdToken={async () => "token"}>
      {panel ? <VideoUploadPanel sourceId="video-library" userId="staff" getIdToken={async () => "token"} onUploaded={() => undefined} /> : null}
      <Location />
    </VideoUploadResults>
  </MemoryRouter>;
}
function Recorder({ label, uploads }: { label: string; uploads: [string, Asset][] }) {
  const record = useRecordVideoUpload();
  return <button type="button" onClick={() => uploads.forEach(([name, asset]) => record?.(name, asset))}>{label}</button>;
}
async function upload(name: string) {
  act(() => routeChosenFiles([new File(["data"], name, { type: "video/mp4", lastModified: 42 })]));
  await screen.findByRole("group", { name: `Details before upload: ${name}` });
  fireEvent.click(screen.getByRole("button", { name: `Start upload ${name}` }));
}
const results = () => within(screen.getByRole("list", { name: "Completed video uploads" }));

beforeEach(() => {
  resetUploadRouter();
  vi.resetAllMocks(); localStorage.clear();
  installTestLockManager();
  vi.mocked(startVideoUpload).mockImplementation(async (_token, _source, file) => ({ success: true, upload: { ...session, sessionId: file.name } }));
});
afterEach(cleanup);

describe("video upload results", () => {
  it("keeps a result that needs follow-up after the upload panel unmounts until staff dismiss it", async () => {
    vi.mocked(transferVideo).mockResolvedValueOnce(ready).mockResolvedValueOnce(failed);
    const view = render(<Workspace panel />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Upload media" })).toBeEnabled());
    await upload("ready.mp4");
    await waitFor(() => expect(results().getByText("ready.mp4")).toBeInTheDocument());
    await upload("failed.mp4");
    await waitFor(() => expect(results().getByText(FAILED_TEXT)).toBeInTheDocument());
    // The result that needs follow-up comes first, and only it can be dismissed.
    const rows = results().getAllByRole("listitem");
    expect(within(rows[0]).getByText("failed.mp4")).toBeInTheDocument();
    expect(results().queryByRole("button", { name: "Dismiss ready.mp4" })).not.toBeInTheDocument();

    view.rerender(<Workspace panel={false} />);
    expect(screen.queryByRole("button", { name: "Upload media" })).not.toBeInTheDocument();
    expect(results().getByText(FAILED_TEXT)).toBeInTheDocument();

    fireEvent.click(results().getByRole("button", { name: "Dismiss failed.mp4" }));
    await waitFor(() => expect(results().queryByText("failed.mp4")).not.toBeInTheDocument());
    expect(results().getByText("ready.mp4")).toBeInTheDocument();
  });

  it("removes a result that needs follow-up when staff open its video", async () => {
    vi.mocked(transferVideo).mockResolvedValueOnce(failed);
    const view = render(<Workspace panel />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Upload media" })).toBeEnabled());
    await upload("failed.mp4");
    await waitFor(() => expect(results().getByText(FAILED_TEXT)).toBeInTheDocument());
    view.rerender(<Workspace panel={false} />);

    fireEvent.click(results().getByRole("button", { name: "View asset failed.mp4" }));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/media/videos/video-library?asset=asset-failed"));
    expect(screen.queryByText("failed.mp4")).not.toBeInTheDocument();
  });

  it("keeps follow-up and processing results from any writable source past the recent-upload limit, and reopens the list for a new follow-up", () => {
    const plain = Array.from({ length: 101 }, (_, index) => [`clip-${index}.mp4`,
      { id: `asset-ready-${index}`, sourceId: "video-library", name: `Clip ${index}`, viewingCopy: { state: "ready" } } as Asset] as [string, Asset]);
    const archive = { id: "asset-archive", sourceId: "archive-working", name: "Archive cut", viewingCopy: { state: "not_prepared" } } as Asset;
    const processing = { id: "asset-processing", sourceId: "video-library", name: "Long cut", viewingCopy: { state: "processing" } } as Asset;
    render(<MemoryRouter><VideoUploadResults userId="staff" getIdToken={async () => "token"}>
      <Recorder label="Record first" uploads={[["archive.mp4", archive], ["processing.mp4", processing], ...plain]} />
      <Recorder label="Record failed" uploads={[["failed.mp4", failed]]} />
    </VideoUploadResults></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Record first" }));
    const rows = results().getAllByRole("listitem");
    expect(rows).toHaveLength(102);
    expect(within(rows[0]).getByText("archive.mp4")).toBeInTheDocument();
    expect(results().getByText("processing.mp4")).toBeInTheDocument();
    expect(results().queryByText("clip-0.mp4")).not.toBeInTheDocument();

    // Staff close the list; a new result that needs follow-up opens it again.
    const details = screen.getByText("Recent video uploads").closest("details")!;
    act(() => { details.open = false; details.dispatchEvent(new Event("toggle")); });
    expect(details.open).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Record failed" }));
    expect(details.open).toBe(true);
    expect(within(results().getAllByRole("listitem")[0]).getByText("failed.mp4")).toBeInTheDocument();
  });
});
