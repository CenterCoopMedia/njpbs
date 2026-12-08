import { beforeEach, describe, expect, it, vi } from "vitest";

// Network boundaries: the report endpoint accepts, and a newer build is deployed, so a missing file is
// explained by the release and a server error is not.
const postFunction = vi.fn(async () => ({}));
vi.mock("./functions", () => ({ postFunction }));
vi.mock("./firebase", () => ({ auth: { currentUser: { getIdToken: async () => "token" } }, emulatorMode: false }));
vi.mock("./perf-receipts", () => ({ adminPerf: { receipt: () => ({ build: "1d81ab1" }) } }));
const fetchAdminBuildRevision = vi.fn(async () => "2e92bc2");
vi.mock("./admin-status", () => ({ fetchAdminBuildRevision }));

const { sendClientErrorReport } = await import("./client-error-reports");
const sentStatuses = () =>
  postFunction.mock.calls
    .map((call) => (call as unknown[])[2] as { status: number | null })
    .map((report) => report.status);

describe("client error report status", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    postFunction.mockClear();
  });

  it("sends a 5xx after a 404 for the same path", async () => {
    const path = "/guide-content/resources/nj-politics.json";
    await sendClientErrorReport({
      kind: "request_failed",
      message: "A Boardwalk file request failed",
      status: 404,
      path,
    });
    await sendClientErrorReport({
      kind: "request_failed",
      message: "A Boardwalk file request failed",
      status: 503,
      path,
    });
    expect(sentStatuses()).toEqual([503]);
  });

  it("reads a failed script's status, so a server error is reported in a stale tab", async () => {
    const fetchMock = vi.fn(
      async (url: string) => new Response(null, { status: url.endsWith("broken.js") ? 502 : 404 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await sendClientErrorReport({
      kind: "asset_load",
      message: "The script file did not load",
      path: "/assets/missing.js",
    });
    await sendClientErrorReport({
      kind: "asset_load",
      message: "The script file did not load",
      path: "/assets/broken.js",
    });
    expect(fetchMock).toHaveBeenCalledWith("/assets/broken.js", expect.objectContaining({ method: "HEAD" }));
    expect(sentStatuses()).toEqual([502]);
    // A file that loads by the time of the probe sends no status, which the endpoint accepts.
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    fetchAdminBuildRevision.mockResolvedValueOnce("1d81ab1");
    await sendClientErrorReport({
      kind: "asset_load",
      message: "The stylesheet file did not load",
      path: "/assets/recovered.css",
    });
    expect(sentStatuses()).toEqual([502, null]);
    vi.unstubAllGlobals();
  });
});
