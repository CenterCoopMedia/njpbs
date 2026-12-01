import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VideoUploadPanel } from "../src/components/VideoUploadPanel";
import { VideoUploadResults } from "../src/components/media/VideoUploadResults";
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
});
