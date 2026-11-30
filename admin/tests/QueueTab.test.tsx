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
    recoveryIds: [] as string[], recoveryTruncated: false })),
  retrySiteUpdate: vi.fn(),
  cmsRecheckPublication: vi.fn(),
  getDocs: vi.fn<(request?: unknown) => Promise<{ docs: Array<{ id: string; data: () => Record<string, unknown> }> }>>(
    async () => ({ docs: [] })),
}));
vi.mock("../src/lib/publish-activity", () => ({ loadPublishActivitySummary: publishMocks.loadPublishActivitySummary }));
vi.mock("../src/lib/site-update-retry", () => ({ retrySiteUpdate: publishMocks.retrySiteUpdate }));
vi.mock("../src/lib/functions", () => ({ cmsRecheckPublication: publishMocks.cmsRecheckPublication }));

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
  publishMocks.loadPublishActivitySummary.mockResolvedValue({ activeCount: 0, recoveryCount: 0, recoveryIds: [], recoveryTruncated: false });
  publishMocks.getDocs.mockReset();
  publishMocks.getDocs.mockResolvedValue({ docs: [] });
  publishMocks.retrySiteUpdate.mockReset();
  publishMocks.cmsRecheckPublication.mockReset();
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
    // The badge shows the server's exact count; its ids are the latest 100 needing recovery.
    const needingRecovery = rows.filter(row => row.status === "failed")
      .sort((a, b) => b.triggeredAt.getTime() - a.triggeredAt.getTime());
    publishMocks.loadPublishActivitySummary.mockResolvedValue({ activeCount: 1, recoveryCount: needingRecovery.length,
      recoveryIds: needingRecovery.slice(0, 100).map(row => row.id), recoveryTruncated: needingRecovery.length > 100 });
    publishMocks.getDocs.mockImplementation(async request => {
      const ids = (request as { parts: Array<{ value: string[] }> }).parts[1].value;
      return { docs: rows.filter(row => ids.includes(row.id)).map(row => ({ id: row.id, data: () => row })) };
    });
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
    const unconfirmed = { status: "public_unconfirmed", triggeredBy: "publisher@example.com",
      changes: "Published homepage update", triggeredAt: triggeredAt.firestoreValue };
    publishMocks.loadPublishActivitySummary.mockResolvedValue({ activeCount: 1, recoveryCount: 1,
      recoveryIds: ["queue-2"], recoveryTruncated: false });
    publishMocks.getDocs.mockResolvedValue({ docs: [{ id: "queue-2", data: () => unconfirmed }] });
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
          { id: "queue-2", data: () => unconfirmed },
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
    // The server's count of requests needing recovery is shown above the table.
    expect(screen.getByText("1 active deployment")).toBeVisible();
    expect(await screen.findByText("1 deployment needing recovery")).toHaveClass(
      "status-badge-failed",
    );
    expect(screen.getAllByText("publisher@example.com")).toHaveLength(2);
    expect(screen.getByText("publisher-1")).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Details: Publication job queue-1" }));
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
    recoveryIds: [id], recoveryTruncated: false });
  publishMocks.cmsRecheckPublication.mockResolvedValue({ success: true, queueId: id, outcome: "confirmed_late",
    message: "Publication confirmed on the public site." });
  publishMocks.getDocs.mockResolvedValue({ docs: [{ id, data: () => ({ status: "success", transport: "post-no-build-v1",
    postProof: { status: "failed", attempts: 4, nextAttemptAt: null }, changes: [{ title: "Older current proof" }] }) }] });
  renderQueue();
  expect(await screen.findByText("1 deployment needing recovery")).toBeVisible();
  expect(screen.getByRole("cell", { name: "Older current proof" })).toBeVisible();
  expect(screen.getByText("Public check failed")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(await screen.findByText("Publication confirmed on the public site.")).toBeVisible();
  // A settled check leaves recovery and lowers the server count by one.
  expect(screen.queryByText(/deployment.*needing recovery/)).not.toBeInTheDocument();
  expect(screen.queryByText("Public check failed")).not.toBeInTheDocument();
  expect(screen.getByText("Completed")).toBeVisible();
  expect(publishMocks.cmsRecheckPublication).toHaveBeenCalledWith("id-token", id);
  expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(1);
  expect(publishMocks.getDocs).toHaveBeenCalledTimes(1);
});

it("re-reads recovery membership when a live job fails, only while the tab is visible and at most once per 30 s", async () => {
  vi.useFakeTimers();
  const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  const setVisibility = (value: string) => Object.defineProperty(document, "visibilityState", { value, configurable: true });
  try {
    const id = "Q".repeat(20);
    const job = (status: string) => ({ docs: [{ id, data: () => ({ status, transport: "page-no-build-v1", triggeredAt: new Date() }) }] });
    let send!: (snapshot: ReturnType<typeof job>) => void;
    firestoreMocks.onSnapshot.mockImplementation((_source, next) => {
      send = next;
      next(job("pending"));
      return firestoreMocks.unsubscribe;
    });
    setVisibility("visible");
    renderQueue();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(1);
    act(() => send(job("failed")));
    await act(async () => { await vi.advanceTimersByTimeAsync(29_000); });
    expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(2);
    act(() => send(job("failed")));
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(2);
    setVisibility("hidden");
    act(() => send(job("pending")));
    act(() => send(job("public_unconfirmed")));
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(2);
    setVisibility("visible");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(3);
  } finally {
    if (visibility) Object.defineProperty(document, "visibilityState", visibility);
    else Reflect.deleteProperty(document, "visibilityState");
    vi.useRealTimers();
  }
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
    // Missing receipts after the window can be checked, but are not counted as recovery work.
    expect(screen.getByText("Public check not recorded")).toBeVisible();
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
    expect(screen.getByText("The earlier public check failed.")).toBeVisible();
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
    expect(screen.getByText("Public check not recorded")).toBeVisible();
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
    expect(screen.queryByText(/deployment.*needing recovery/)).not.toBeInTheDocument();
    const receipt = { ...identity, verifiedAt: Date.now() };
    act(() => sendContext({ docs: [{ id, data: () => ({ ...row, consumerReceipts: { pages: receipt, posts: receipt, home: receipt } }) }] }));
    expect(screen.getByText("Completed")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
    expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["summary", "documents"])("keeps live activity available when the additional proof %s read fails, with a working retry", async source => {
  const failedPage = { status: "failed", transport: "page-no-build-v1",
    changes: [{ collection: "cmsPages", id: "contact", title: "Failed page request" }] };
  firestoreMocks.onSnapshot.mockImplementation((_request, next) => {
    next({ docs: [{ id: "failed-page", data: () => failedPage }] });
    return firestoreMocks.unsubscribe;
  });
  const id = "P".repeat(20);
  const summary = { activeCount: 0, recoveryCount: 2, recoveryIds: [id, "failed-page"], recoveryTruncated: false };
  if (source === "summary") publishMocks.loadPublishActivitySummary.mockRejectedValueOnce(new Error("offline"));
  else publishMocks.getDocs.mockRejectedValueOnce(new Error("offline"));
  publishMocks.loadPublishActivitySummary.mockResolvedValue(summary);
  publishMocks.getDocs.mockResolvedValue({ docs: [{ id, data: () => ({ status: "success", transport: "post-no-build-v1",
    postProof: { status: "failed", attempts: 4, nextAttemptAt: null }, changes: [{ title: "Older current proof" }] }) },
  { id: "failed-page", data: () => failedPage }] });
  renderQueue();
  expect(await screen.findByText("Some recovery requests could not be loaded")).toBeVisible();
  expect(screen.getByRole("table", { name: "Publish activity" })).toBeVisible();
  expect(screen.getByRole("cell", { name: "Failed page request" })).toBeVisible();
  // Without the server's recovery list, no row is offered as recovery work and no count is shown.
  expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
  expect(screen.queryByText(/deployment.*needing recovery/)).not.toBeInTheDocument();
  expect(screen.queryByText("Publish activity could not be loaded")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry recovery checks" }));
  expect(await screen.findByRole("cell", { name: "Older current proof" })).toBeVisible();
  expect(screen.getByRole("cell", { name: "Failed page request" })).toBeVisible();
  expect(screen.getAllByRole("button", { name: "Check again" })).toHaveLength(2);
  expect(screen.getByText("2 deployments needing recovery")).toBeVisible();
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
  // Recovery actions and the count wait for the server's recovery list.
  expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
  expect(screen.queryByText(/deployment.*needing recovery/)).not.toBeInTheDocument();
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
    recoveryIds: [], contextRetry: { queueId: id, createdAt: "2026-11-04T12:00:00Z" } });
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
  expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(1);
  expect(publishMocks.getDocs).not.toHaveBeenCalled();
  expect(firestoreMocks.onSnapshot).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole("button", { name: "Refresh publish activity" }));
  expect(await screen.findByRole("button", { name: "Retry site update" })).toBeEnabled();
  expect(screen.getByText("Site update failed")).toBeVisible();
  expect(screen.queryByText(message)).not.toBeInTheDocument();
  expect(publishMocks.loadPublishActivitySummary).toHaveBeenCalledTimes(2);
  expect(publishMocks.getDocs).not.toHaveBeenCalled();
});

it.each(["success", "failed"])("preserves newer live %s and moved focus when the retry response arrives later", async status => {
  const callbacks: Array<(snapshot: { docs: Array<{ id: string; data: () => Record<string, unknown> }> }) => void> = [];
  firestoreMocks.onSnapshot.mockImplementation((_request, next) => {
    callbacks.push(next); next({ docs: [] }); return firestoreMocks.unsubscribe;
  });
  const id = "G".repeat(20);
  publishMocks.loadPublishActivitySummary.mockResolvedValue({ activeCount: 0, recoveryCount: 1,
    recoveryIds: [], contextRetry: { queueId: id, createdAt: null } });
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
