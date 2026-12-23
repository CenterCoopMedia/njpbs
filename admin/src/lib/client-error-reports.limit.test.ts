import { beforeEach, describe, expect, it, vi } from "vitest";

// Network boundary: the report endpoint answers 503 at once.
const postFunction = vi.fn(async (): Promise<unknown> => {
  throw new Error("503 Service Unavailable");
});
vi.mock("./functions", () => ({ postFunction }));
vi.mock("./firebase", () => ({ auth: { currentUser: { getIdToken: async () => "token" } }, emulatorMode: false }));
vi.mock("./perf-receipts", () => ({ adminPerf: { receipt: () => ({ build: "1d81ab1" }) } }));
vi.mock("./admin-status", () => ({ fetchAdminBuildRevision: vi.fn(async () => null) }));

const { sendClientErrorReport } = await import("./client-error-reports");

// Every Boardwalk script is under /assets/.
const source = `${window.location.origin}/assets/index-a.js`;

describe("client error report limit", () => {
  beforeEach(() => window.sessionStorage.clear());

  it("counts failed attempts, so a fast 503 cannot call the endpoint more than 20 times a minute", async () => {
    for (let index = 0; index < 30; index += 1) {
      await sendClientErrorReport({
        kind: "window_error",
        message: `Error ${String.fromCharCode(97 + index)}`,
        source,
      });
    }
    await sendClientErrorReport({ kind: "window_error", message: "Error a", source });
    expect(postFunction).toHaveBeenCalledTimes(20);
  });

  it("starts the repeat window when the report is sent, not when a slow reply arrives", async () => {
    let clock = Date.now() + 10 * 60_000;
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    const start = clock;
    postFunction.mockReset().mockImplementation(async () => {
      clock += 14_000;
      return {};
    });
    await sendClientErrorReport({ kind: "route_crash", message: "TypeError: x is undefined" });
    clock = start + 61_000;
    await sendClientErrorReport({ kind: "route_crash", message: "TypeError: x is undefined" });
    now.mockRestore();
    expect(postFunction).toHaveBeenCalledTimes(2);
  });
});
