import { beforeEach, describe, expect, it, vi } from "vitest";

// Network boundary: the report endpoint answers 503 at once.
const postFunction = vi.fn(async () => {
  throw new Error("503 Service Unavailable");
});
vi.mock("./functions", () => ({ postFunction }));
vi.mock("./firebase", () => ({ auth: { currentUser: { getIdToken: async () => "token" } }, emulatorMode: false }));
vi.mock("./perf-receipts", () => ({ adminPerf: { receipt: () => ({ build: "1d81ab1" }) } }));
vi.mock("./admin-status", () => ({ fetchAdminBuildRevision: vi.fn(async () => null) }));

const { sendClientErrorReport } = await import("./client-error-reports");

describe("client error report limit", () => {
  beforeEach(() => window.sessionStorage.clear());

  it("counts failed attempts, so a fast 503 cannot call the endpoint more than 20 times a minute", async () => {
    for (let index = 0; index < 30; index += 1) {
      await sendClientErrorReport({ kind: "window_error", message: `Error ${String.fromCharCode(97 + index)}` });
    }
    await sendClientErrorReport({ kind: "window_error", message: "Error a" });
    expect(postFunction).toHaveBeenCalledTimes(20);
  });
});
