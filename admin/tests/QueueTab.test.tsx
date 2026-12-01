import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueueTab } from "../src/components/QueueTab";
import type { PublishActivitySummary } from "../src/lib/publish-activity";

const authMocks = vi.hoisted(() => ({
  getIdToken: vi.fn(async () => "id-token"),
}));

const shellMocks = vi.hoisted(() => ({
  principal: { id: "admin", grants: [{ role: "admin" }] } as {
    id: string;
    grants: Array<{ role: string; sections?: string[] }>;
  },
}));

const publishMocks = vi.hoisted(() => ({
  loadPublishActivitySummary: vi.fn(async (): Promise<PublishActivitySummary> => ({ activeCount: 0, recoveryCount: 0,
    postProofRecoveryIds: [] as string[], postProofRecoveryTruncated: false })),
  retrySiteUpdate: vi.fn(),
  cmsRecheckPublication: vi.fn(),
  getDocs: vi.fn(async () => ({ docs: [] as Array<{ id: string; data: () => Record<string, unknown> }> })),
}));
vi.mock("../src/lib/publish-activity", () => ({ loadPublishActivitySummary: publishMocks.loadPublishActivitySummary }));
vi.mock("../src/lib/site-update-retry", () => ({ retrySiteUpdate: publishMocks.retrySiteUpdate }));
vi.mock("../src/lib/functions", async importOriginal => ({ ...await importOriginal<object>(),
  cmsRecheckPublication: publishMocks.cmsRecheckPublication }));

const firestoreMocks = vi.hoisted(() => {
  const testDb = { name: "test-db" };
  const collection = vi.fn((database: unknown, path: string) => ({
    database,
    path,
  }));
  const orderBy = vi.fn((field: string, direction: string) => ({
    field,
    direction,
  }));
  const query = vi.fn((...parts: unknown[]) => ({ parts }));
  const unsubscribe = vi.fn();
  const onSnapshot = vi.fn();

  return {
    collection,
    onSnapshot,
    orderBy,
    query,
    testDb,
    unsubscribe,
  };
});

vi.mock("../src/context/AuthContext", () => ({
  useAuth: () => ({ getIdToken: authMocks.getIdToken }),
}));

vi.mock("../src/routes/ShellContext", () => ({
  useShell: () => ({ principal: shellMocks.principal }),
}));

vi.mock("firebase/firestore", () => ({
  documentId: () => "__name__",
  getDocs: publishMocks.getDocs,
  limit: (count: number) => ({ limit: count }),
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  collection: firestoreMocks.collection,
  onSnapshot: firestoreMocks.onSnapshot,
  orderBy: firestoreMocks.orderBy,
  query: firestoreMocks.query,
}));

vi.mock("../src/lib/firebase", () => ({
  db: firestoreMocks.testDb,
  firebaseConfig: { projectId: "demo-njpbs" },
}));

function timestamp(value: string) {
  const date = new Date(value);
  return {
    date,
    firestoreValue: {
      toDate: () => date,
    },
  };
}

function renderQueue() {
  return render(
    <MemoryRouter>
      <QueueTab />
    </MemoryRouter>,
  );
}

function emptyPublishQueue() {
  firestoreMocks.onSnapshot.mockImplementation((_queueQuery, next) => {
    next({ docs: [] });
    return firestoreMocks.unsubscribe;
  });
}

afterEach(() => {
  vi.clearAllMocks();
  publishMocks.loadPublishActivitySummary.mockReset();
  publishMocks.loadPublishActivitySummary.mockResolvedValue({ activeCount: 0, recoveryCount: 0, postProofRecoveryIds: [], postProofRecoveryTruncated: false });
  publishMocks.getDocs.mockReset();
  publishMocks.getDocs.mockResolvedValue({ docs: [] });
  publishMocks.retrySiteUpdate.mockReset();
  authMocks.getIdToken.mockReset();
  authMocks.getIdToken.mockResolvedValue("id-token");
  firestoreMocks.onSnapshot.mockReset();
  shellMocks.principal = { id: "admin", grants: [{ role: "admin" }] };
});

describe("QueueTab", () => {
  it.each(["success", "failed"])("bounds large %s histories and keeps older pending and failed jobs visible", async status => {
    const rows = [
      ...Array.from({ length: 1000 }, (_, index) => ({ id: `done-${index}`,
        status, triggeredAt: new Date(100_000 + index * 1000) })),
      { id: "older-pending", status: "pending", triggeredAt: new Date(1000) },
      { id: "older-failed", status: "failed", triggeredAt: new Date(2000) },
    ];
    let documentsRead = 0;
    firestoreMocks.onSnapshot.mockImplementation((request, next) => {
      let selected = rows.slice();
      for (const part of request.parts.slice(1)) {
        if (part.op === "in") selected = selected.filter(row => part.value.includes(row.status));
        if (part.field === "triggeredAt") selected.sort((a, b) => b.triggeredAt.getTime() - a.triggeredAt.getTime());
        if (part.limit) selected = selected.slice(0, part.limit);
      }
      documentsRead += selected.length;
      next({ docs: selected.map(row => ({ id: row.id, data: () => row })) });
      return firestoreMocks.unsubscribe;
    });
    // The badge shows the server's exact count, past the listener bounds.
    publishMocks.loadPublishActivitySummary.mockResolvedValue({ activeCount: 1, recoveryCount: status === "success" ? 1 : 1001,
      postProofRecoveryIds: [], postProofRecoveryTruncated: false });
    renderQueue();
    expect(await screen.findByText("1 active deployment")).toBeVisible();
    expect(await screen.findByText(status === "success" ? "1 deployment needing recovery" : "1001 deployments needing recovery")).toBeVisible();
    expect(documentsRead).toBe(status === "success" ? 102 : 202);
    expect(screen.getAllByRole("row")).toHaveLength(status === "success" ? 103 : 102);
  });

  it("refuses an oversized attention list instead of hiding active jobs", async () => {
    firestoreMocks.onSnapshot.mockImplementation((_request, next) => {
      next({ docs: Array.from({ length: 501 }, (_, index) => ({ id: `active-${index}`,
        data: () => ({ status: "pending" }) })) });
      return firestoreMocks.unsubscribe;
    });
    renderQueue();
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many active publication requests");
  });


  it("announces a pending publish activity refresh and guards repeated activation", async () => {
    firestoreMocks.onSnapshot.mockImplementation(() => firestoreMocks.unsubscribe);
    renderQueue();
    const refresh = await screen.findByRole("button", { name: "Refresh publish activity: Refreshing publish activity" });
    await waitFor(() => expect(firestoreMocks.onSnapshot).toHaveBeenCalledTimes(3));
    expect(refresh).toHaveAttribute("aria-busy", "true");
    expect(refresh).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("status", { name: "Loading publish activity" })).toBeVisible();
    fireEvent.click(refresh);
    fireEvent.click(refresh);
    expect(firestoreMocks.onSnapshot).toHaveBeenCalledTimes(3);
  });

  it("subscribes administrators to publish activity separately", async () => {
    const triggeredAt = timestamp("2026-07-07T16:00:00.000Z");
    publishMocks.loadPublishActivitySummary.mockResolvedValue({ activeCount: 1, recoveryCount: 1,
      postProofRecoveryIds: [], postProofRecoveryTruncated: false });
    firestoreMocks.onSnapshot.mockImplementation((_queueQuery, next) => {
      next({
        docs: [
          {
            id: "queue-1",
            data: () => ({
              status: "success",
              triggeredBy: "publisher-1",
              triggeredByEmail: "publisher@example.com",
              changes: "Published schedule update",
              triggeredAt: triggeredAt.firestoreValue,
              completedAt: timestamp("2026-07-07T16:02:00.000Z").firestoreValue,
              transport: "serializer",
            }),
          },
          {
            id: "queue-2",
            data: () => ({
              status: "public_unconfirmed",
              triggeredBy: "publisher@example.com",
              changes: "Published homepage update",
              triggeredAt: triggeredAt.firestoreValue,
            }),
          },
          {
            id: "queue-3",
            data: () => ({
              status: "reserved",
              triggeredBy: "scheduler",
              changes: "Scheduled newsroom update",
              triggeredAt: triggeredAt.firestoreValue,
            }),
          },
        ],
      });
      return firestoreMocks.unsubscribe;
    });

    renderQueue();

    await waitFor(() => {
      expect(firestoreMocks.collection).toHaveBeenCalledWith(
        firestoreMocks.testDb,
        "cmsPublishQueue",
      );
      expect(firestoreMocks.orderBy).toHaveBeenCalledWith(
        "triggeredAt",
        "desc",
      );
    });
    expect(screen.getByRole("heading", { name: "Publish activity" })).toBeVisible();
    expect(
      screen.getAllByText(triggeredAt.date.toLocaleString()),
    ).toHaveLength(3);
    // The server's recovery count is shown above the table.
    expect(screen.getByText("1 active deployment")).toBeVisible();
    expect(await screen.findByText("1 deployment needing recovery")).toHaveClass(
      "status-badge-failed",
    );
    expect(screen.getAllByText("publisher@example.com")).toHaveLength(2);
    expect(screen.getByText("publisher-1")).not.toBeVisible();
    fireEvent.click(screen.getAllByRole("button", { name: /^Details: Publication job / })[0]);
    expect(screen.getByText("publisher-1")).toBeVisible();
    expect(screen.getByText("2026-07-07T16:02:00.000Z")).toBeVisible();
    expect(screen.getByText("serializer")).toBeVisible();
    expect(
      screen.getByText("Check live versions on the content record"),
    ).toBeVisible();
  });

  it("renders no deployment timestamp when triggeredAt is missing", async () => {
    const createdAt = timestamp("2026-07-06T16:00:00.000Z");
    firestoreMocks.onSnapshot.mockImplementation((_queueQuery, next) => {
      next({
        docs: [
          {
            id: "queue-1",
            data: () => ({
              status: "success",
              triggeredBy: "publisher@example.com",
              changes: "Published schedule update",
              createdAt: createdAt.firestoreValue,
            }),
          },
        ],
      });
      return firestoreMocks.unsubscribe;
    });

    renderQueue();

    expect(await screen.findByText("Time unavailable")).toBeInTheDocument();
    expect(
      screen.queryByText(createdAt.date.toLocaleString()),
    ).not.toBeInTheDocument();
  });

  it("restarts a failed publish subscription for an administrator", async () => {
    const failures: Array<(error: Error) => void> = [];
    firestoreMocks.onSnapshot.mockImplementation((_queueQuery, next, error) => {
      failures.push(error);
      if (firestoreMocks.onSnapshot.mock.calls.length >= 4) next({ docs: [] });
      return firestoreMocks.unsubscribe;
    });

    renderQueue();
    firestoreMocks.unsubscribe.mockClear();

    act(() => failures[0](new Error("offline")));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Publish activity could not be loaded",
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Try loading publish activity again",
      }),
    );

    await waitFor(() =>
      expect(firestoreMocks.onSnapshot).toHaveBeenCalledTimes(6),
    );
    expect(firestoreMocks.unsubscribe).toHaveBeenCalledTimes(3);
    expect(await screen.findByText("No deployment requests yet.")).toBeVisible();
  });
});


it("loads activity with 151 historical superseded failed proofs and no current recovery, without rescanning on snapshots", async () => {
  const history = Array.from({ length: 151 }, (_, index) => ({
    id: `H${String(index).padStart(19, "0")}`, status: "success", transport: "post-no-build-v1",
    postProof: { status: "failed", attempts: 4, nextAttemptAt: null }, triggeredAt: new Date(1000 + index),
  }));
  let historyChanged!: (snapshot: { docs: Array<{ id: string; data: () => typeof history[number] }> }) => void;
  firestoreMocks.onSnapshot.mockImplementation((request, next) => {
    const historical = request.parts.some((part: { field?: string }) => part.field === "triggeredAt") &&
      !request.parts.some((part: { op?: string }) => part.op === "in");
    if (historical) { historyChanged = next; next({ docs: history.slice(-100).map(row => ({ id: row.id, data: () => row })) }); }
    else next({ docs: [] });
    return firestoreMocks.unsubscribe;
  });
  renderQueue();
  expect(await screen.findByRole("table", { name: "Publish activity" })).toBeVisible();
  expect(screen.queryByText(/deployment.*needing recovery/)).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getAllByTestId("queue-item")).toHaveLength(100);
  expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(1);
  act(() => historyChanged({ docs: history.slice(-100).map(row => ({ id: row.id, data: () => row })) }));
  expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(1);
  expect(publishMocks.getDocs).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Refresh publish activity" }));
  await waitFor(() => expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(2));
});
it("loads an older current failed proof by the bounded server-selected identity", async () => { emptyPublishQueue();
  const id = "P".repeat(20);
  publishMocks.loadPublishActivitySummary.mockResolvedValue({ activeCount: 0, recoveryCount: 1,
    postProofRecoveryIds: [id], postProofRecoveryTruncated: false });
  publishMocks.getDocs.mockResolvedValue({ docs: [{ id, data: () => ({ status: "success", transport: "post-no-build-v1",
    postProof: { status: "failed", attempts: 4, nextAttemptAt: null }, changes: [{ title: "Older current proof" }] }) }] });
  renderQueue();
  expect(await screen.findByText("1 deployment needing recovery")).toBeVisible();
  expect(screen.getByRole("cell", { name: "Older current proof" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Check again" })).toBeVisible();
  expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(1);
  expect(publishMocks.getDocs).toHaveBeenCalledTimes(1);
  // A confirmed check reads the server count once more.
  publishMocks.cmsRecheckPublication.mockResolvedValueOnce({ success: true, queueId: id, outcome: "confirmed_late",
    message: "Publication confirmed on the public site." });
  publishMocks.loadPublishActivitySummary.mockResolvedValueOnce({ activeCount: 0, recoveryCount: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(screen.queryByText(/deployment.*needing recovery/)).not.toBeInTheDocument());
  expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(2);
});

it("asks for a refresh instead of keeping a stale count when the count read after a check fails", async () => { emptyPublishQueue();
  const id = "P".repeat(20);
  publishMocks.loadPublishActivitySummary.mockResolvedValueOnce({ activeCount: 0, recoveryCount: 2,
    postProofRecoveryIds: [id], postProofRecoveryTruncated: false }).mockRejectedValueOnce(new Error("offline"));
  publishMocks.getDocs.mockResolvedValue({ docs: [{ id, data: () => ({ status: "success", transport: "post-no-build-v1",
    postProof: { status: "failed", attempts: 4, nextAttemptAt: null }, changes: [{ title: "Older current proof" }] }) }] });
  publishMocks.cmsRecheckPublication.mockResolvedValueOnce({ success: true, queueId: id, outcome: "confirmed_late",
    message: "Publication confirmed on the public site." });
  renderQueue();
  expect(await screen.findByText("2 deployments needing recovery")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(await screen.findByText("The recovery count could not be updated. Refresh publish activity.")).toBeVisible();
  expect(screen.queryByText(/deployment.*needing recovery/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Retry recovery checks" })).toBeVisible();
});

it("keeps the count from the latest read when the opening read finishes after a settled check", async () => {
  const id = "P".repeat(20);
  firestoreMocks.onSnapshot.mockImplementation((request, next) => {
    const failedOnly = request.parts.some((part: { op?: string; value?: string[] }) => part.op === "in" && part.value?.includes("failed"));
    next({ docs: failedOnly || request.parts.length < 3 ? [{ id, data: () => ({ status: "failed", transport: "post-no-build-v1",
      triggeredAt: new Date(1_000), changes: [{ title: "Failed Post" }] }) }] : [] });
    return firestoreMocks.unsubscribe;
  });
  let finishOpening!: (summary: PublishActivitySummary) => void;
  publishMocks.loadPublishActivitySummary
    .mockImplementationOnce(() => new Promise(resolve => { finishOpening = resolve; }))
    .mockResolvedValueOnce({ activeCount: 0, recoveryCount: 0 });
  publishMocks.cmsRecheckPublication.mockResolvedValueOnce({ success: true, queueId: id, outcome: "confirmed_late",
    message: "Publication confirmed on the public site." });
  renderQueue();
  fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
  await waitFor(() => expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(2));
  await act(async () => { finishOpening({ activeCount: 0, recoveryCount: 1, postProofRecoveryIds: [], postProofRecoveryTruncated: false }); });
  expect(screen.queryByText(/deployment.*needing recovery/)).not.toBeInTheDocument();
});

it("offers a record check when its confirmation window expires without a fresh read", async () => {
  vi.useFakeTimers();
  try {
    const id = "R".repeat(20);
    const createdAt = new Date(Date.now() - 299_000);
    firestoreMocks.onSnapshot.mockImplementation((_request, next) => {
      next({ docs: [{ id, data: () => ({ status: "success", transport: "public-context-no-build-v1",
        recordPublication: { family: "events", rendererSha: "a".repeat(40), contextRevision: 2, contextDigest: "b".repeat(64) },
        lastPublicCheck: { outcome: "failed", queueStatus: "success", alertEpoch: null, message: "The earlier public check failed." },
        triggeredAt: createdAt, createdAt }) }] });
      return firestoreMocks.unsubscribe;
    });
    renderQueue();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
    expect(screen.queryByText("The earlier public check failed.")).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
    // Missing receipts can be checked, but are not counted as recovery work.
    expect(screen.getByText("Public check not recorded")).toBeVisible();
    expect(screen.queryByText(/deployment.*needing recovery/)).not.toBeInTheDocument();
    expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("tracks a settings check without a triggered timestamp through its deadline and confirmation", async () => {
  vi.useFakeTimers();
  try {
    const id = "S".repeat(20);
    const createdAt = new Date(Date.now() - 299_000);
    const identity = { rendererSha: "a".repeat(40), contextRevision: 2, contextDigest: "b".repeat(64) };
    const row = { status: "success", transport: "public-context-no-build-v1", settingsPublication: identity, createdAt };
    publishMocks.loadPublishActivitySummary.mockResolvedValue({ activeCount: 0, recoveryCount: 0, contextRecheckIds: [id] });
    let sendContext!: (snapshot: { docs: Array<{ id: string; data: () => Record<string, unknown> }> }) => void;
    firestoreMocks.onSnapshot.mockImplementation((source, next) => {
      if (source.parts.some((part: { field?: string }) => part.field === "__name__")) {
        sendContext = next;
        next({ docs: [{ id, data: () => row }] });
      } else next({ docs: [] });
      return firestoreMocks.unsubscribe;
    });
    renderQueue();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("cell", { name: "Site settings update" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
    expect(screen.getByText("Public check not recorded")).toBeVisible();
    expect(screen.queryByText(/deployment.*needing recovery/)).not.toBeInTheDocument();
    const receipt = { ...identity, verifiedAt: Date.now() };
    act(() => sendContext({ docs: [{ id, data: () => ({ ...row, consumerReceipts: { pages: receipt, posts: receipt, home: receipt } }) }] }));
    expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
    expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["summary", "documents"])("keeps live activity available when the additional proof %s read fails, with a working retry", async source => {
  firestoreMocks.onSnapshot.mockImplementation((_request, next) => {
    next({ docs: [{ id: "failed-page", data: () => ({ status: "failed", transport: "page-no-build-v1",
      changes: [{ collection: "cmsPages", id: "contact", title: "Failed page request" }] }) }] });
    return firestoreMocks.unsubscribe;
  });
  const id = "P".repeat(20);
  const summary = { activeCount: 0, recoveryCount: 2, postProofRecoveryIds: [id], postProofRecoveryTruncated: false };
  if (source === "summary") publishMocks.loadPublishActivitySummary.mockRejectedValueOnce(new Error("offline"));
  else publishMocks.getDocs.mockRejectedValueOnce(new Error("offline"));
  publishMocks.loadPublishActivitySummary.mockResolvedValue(summary);
  publishMocks.getDocs.mockResolvedValue({ docs: [{ id, data: () => ({ status: "success", transport: "post-no-build-v1",
    postProof: { status: "failed", attempts: 4, nextAttemptAt: null }, changes: [{ title: "Older current proof" }] }) }] });
  renderQueue();
  expect(await screen.findByText("Some recovery requests could not be loaded")).toBeVisible();
  expect(screen.getByRole("table", { name: "Publish activity" })).toBeVisible();
  expect(screen.getByRole("cell", { name: "Failed page request" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
  expect(screen.queryByText("Publish activity could not be loaded")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry recovery checks" }));
  expect(await screen.findByRole("cell", { name: "Older current proof" })).toBeVisible();
  expect(screen.getByRole("cell", { name: "Failed page request" })).toBeVisible();
  expect(screen.queryByText("Some recovery requests could not be loaded")).not.toBeInTheDocument();
  expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(2);
});

it("shows live requests while the additional proof summary never resolves", async () => {
  publishMocks.loadPublishActivitySummary.mockImplementation(() => new Promise(() => {}));
  firestoreMocks.onSnapshot.mockImplementation((_request, next) => {
    next({ docs: [{ id: "failed-page", data: () => ({ status: "failed", transport: "page-no-build-v1",
      changes: [{ collection: "cmsPages", id: "contact", title: "Failed page request" }] }) },
    { id: "failed-update", data: () => ({ status: "failed", transport: "public-context-no-build-v1", changes: [] }) }] });
    return firestoreMocks.unsubscribe;
  });
  renderQueue();
  expect(await screen.findByRole("table", { name: "Publish activity" })).toBeVisible();
  expect(screen.getByRole("cell", { name: "Failed page request" })).toBeVisible();
  const siteUpdate = screen.getByRole("cell", { name: "Site-wide update" });
  expect(siteUpdate).toBeVisible();
  expect(siteUpdate.closest("tr")).toHaveTextContent("The accepted site update did not complete.");
  expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Refresh publish activity" })).toBeEnabled();
  expect(screen.getByText("Checking public confirmations and site updates…")).toBeVisible();
  expect(screen.queryByRole("status", { name: "Loading publish activity" })).not.toBeInTheDocument();
  expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(1);
});

it("retries the current generic update without extra reads and clears accepted feedback on explicit refresh", async () => {
  const callbacks: Array<(snapshot: { docs: [] }) => void> = [];
  firestoreMocks.onSnapshot.mockImplementation((_request, next) => {
    callbacks.push(next); next({ docs: [] }); return firestoreMocks.unsubscribe;
  });
  const id = "G".repeat(20), message = "Retrying the accepted site update.";
  publishMocks.loadPublishActivitySummary.mockResolvedValue({ activeCount: 0, recoveryCount: 1,
    postProofRecoveryIds: [], contextRetry: { queueId: id, createdAt: "2026-11-04T12:00:00Z" } });
  publishMocks.retrySiteUpdate.mockResolvedValue({ success: true, queueId: id, status: "pending", message });
  renderQueue();
  const retry = await screen.findByRole("button", { name: "Retry site update" });
  retry.focus(); fireEvent.click(retry);
  await waitFor(() => expect(publishMocks.retrySiteUpdate).toHaveBeenCalledWith("id-token", id));
  const result = await screen.findByText(message);
  await waitFor(() => expect(result.closest("div[tabindex='-1']")).toHaveFocus());
  expect(screen.queryByRole("button", { name: "Retry site update" })).not.toBeInTheDocument();
  act(() => callbacks.forEach(next => next({ docs: [] })));
  expect(screen.queryByText("Site update failed")).not.toBeInTheDocument();
  expect(screen.getByText(message)).toBeVisible();
  // The accepted retry reads only the recovery count again: no documents or listeners.
  await waitFor(() => expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(2));
  expect(publishMocks.loadPublishActivitySummary).toHaveBeenLastCalledWith("id-token");
  expect(publishMocks.getDocs).not.toHaveBeenCalled();
  expect(firestoreMocks.onSnapshot).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole("button", { name: "Refresh publish activity" }));
  expect(await screen.findByRole("button", { name: "Retry site update" })).toBeEnabled();
  expect(screen.getByText("Site update failed")).toBeVisible();
  expect(screen.queryByText(message)).not.toBeInTheDocument();
  expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(3);
  expect(publishMocks.getDocs).not.toHaveBeenCalled();
});

it.each(["success", "failed"])("preserves newer live %s and moved focus when the retry response arrives later", async status => {
  const callbacks: Array<(snapshot: { docs: Array<{ id: string; data: () => Record<string, unknown> }> }) => void> = [];
  firestoreMocks.onSnapshot.mockImplementation((_request, next) => {
    callbacks.push(next); next({ docs: [] }); return firestoreMocks.unsubscribe;
  });
  const id = "G".repeat(20);
  publishMocks.loadPublishActivitySummary.mockResolvedValue({ activeCount: 0, recoveryCount: 1,
    postProofRecoveryIds: [], contextRetry: { queueId: id, createdAt: null } });
  let resolve!: (value: unknown) => void;
  publishMocks.retrySiteUpdate.mockImplementation(() => new Promise(done => { resolve = done; }));
  renderQueue();
  const button = await screen.findByRole("button", { name: "Retry site update" });
  button.focus(); fireEvent.click(button);
  await waitFor(() => expect(publishMocks.retrySiteUpdate).toHaveBeenCalledTimes(1));
  act(() => callbacks[0]({ docs: [{ id, data: () => ({ status, transport: "public-context-no-build-v1",
    triggeredAt: new Date(), changes: [] }) }] }));
  const refresh = screen.getByRole("button", { name: "Refresh publish activity" });
  refresh.focus();
  await act(async () => resolve({ success: true, queueId: id, status: "pending", message: "Retrying the accepted site update." }));
  expect(await screen.findByText(status === "success" ? "Completed" : "Site update failed")).toBeVisible();
  expect(screen.getByRole("cell", { name: "Site-wide update" })).toBeVisible();
  expect(screen.queryByText("Site update queued")).not.toBeInTheDocument();
  expect(refresh).toHaveFocus();
});
