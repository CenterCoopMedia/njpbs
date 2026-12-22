import { useEffect, useState } from "react";
import { MemoryRouter } from "react-router";
import type { Principal } from "../../../packages/content-core/src/rbac";
import { ContentBrowseWorkspace } from "../components/ContentBrowseWorkspace";
import { CuezTransferWorkspace } from "../components/cuez-transfer-workspace";
import type { QueueItem } from "../components/QueueList";
import { QueueSurface } from "../components/QueueSurface";
import type { UsageFriction, UsageReport } from "../lib/boardwalk-usage";
import type { CuezApi } from "../lib/cuez-transfers";
import { BoardwalkUsageSurface } from "../routes/BoardwalkUsageRoute";
import { createCuezFixtureApi } from "./cuez-fixtures";

export type FirstLoadPage = "empty-list" | "pages" | "queue" | "storydesk" | "usage";

const owner: Principal = { id: "gallery", grants: [{ role: "super_admin" }] };
const both = <T,>(value: T) => ({ newsroom: value, product: value });
const repeat = { items: 0, repeats: 0, repeatedItems: 0 };
const friction: UsageFriction = { transitions: 0, backForth: 0, pairs: [], publish: repeat, preview: repeat };
const usage = (days: number): UsageReport => ({
  days,
  analyticsEnabled: false,
  generatedAt: "2026-12-22T15:00:00Z",
  firstCollectedDate: null,
  easternFromDate: null,
  timezone: "America/New_York",
  history: {
    status: "ready",
    start: "2026-11-22T00:00:00Z",
    end: "2026-12-22T15:00:00Z",
    actions: [
      { id: "auth.login", label: "Accepted sign-ins", count: 84 },
      { id: "cms.publish", label: "Publish requests (all content)", count: 56 },
    ],
  },
  daily: [],
  weekly: [],
  weekCompare: { thisWeek: both(null), lastWeek: both(null) },
  sessions: both({ sessions: 0, visibleMs: 0 }),
  activePeople: { status: "unavailable" },
  roleActivity: { status: "unavailable", rows: [] },
  hourMs: both(Array.from({ length: 7 }, () => Array<number>(24).fill(0))),
  screens: [],
  actions: [],
  friction: { current: both(friction), prior: both(friction), jobs: { status: "unavailable" } },
  contentFlow: { status: "unavailable" },
  problemReports: { status: "unavailable" },
  excludedAccounts: null,
});

function QueueFirstLoad({ jobs, delayed }: { jobs: QueueItem[]; delayed: Delayed }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    void delayed(async () => 1)()
      .then(setStep)
      .then(delayed(async () => 2))
      .then(setStep);
    // The two waits run once, as the page's two reads do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <QueueSurface
      publishItems={step ? jobs : []}
      publishLoading={step === 0}
      publishError={null}
      publishRecoveryLoading={step === 1}
      publishRecoveryCount={0}
      onPublishRefresh={() => {}}
    />
  );
}

type Delayed = <A extends unknown[], T>(load: (...args: A) => Promise<T>) => (...args: A) => Promise<T>;

export function FirstLoadSpecimen({
  page,
  delayed,
  jobs,
}: {
  page: FirstLoadPage;
  /** Holds a read for the gallery's `delay` time. */
  delayed: Delayed;
  jobs: QueueItem[];
}) {
  const [api] = useState<CuezApi>(() => {
    const ready = createCuezFixtureApi();
    return {
      ...ready,
      status: delayed(ready.status),
      resources: delayed(async (kind) => ({
        items: Array.from({ length: 25 }, (_, index) => ({
          resource: { kind, id: `sample-item-${index}` },
          label: `Statehouse interview ${index + 1}`,
          detail: "A prepared web viewing copy",
        })),
        nextCursor: "next",
      })),
    };
  });
  const [loadUsage] = useState(() => delayed(async (days: number) => usage(days)));
  const [listRecords] = useState(() => delayed(async () => ({ records: [], page: 1, pageCount: 1, total: 0 })));
  const [loadPages] = useState(() =>
    delayed(async () => [
      {
        id: "home",
        title: "Home",
        path: "/",
        section: "station",
        status: "published",
        published: true,
        version: 2,
        contentVersion: 2,
        publishedSourceVersion: 2,
        publishedContentVersion: 2,
      },
    ]),
  );
  return (
    <MemoryRouter initialEntries={[page === "empty-list" ? "/content/sponsor" : "/content"]}>
      {page === "storydesk" ? (
        <CuezTransferWorkspace api={api} />
      ) : page === "usage" ? (
        <BoardwalkUsageSurface load={loadUsage} />
      ) : page === "queue" ? (
        <QueueFirstLoad jobs={jobs} delayed={delayed} />
      ) : (
        <ContentBrowseWorkspace
          principal={owner}
          surface={page === "pages" ? { kind: "page-list" } : { kind: "record-list", record: "sponsor" }}
          listRecords={listRecords}
          pageDirectoryApi={
            page === "pages"
              ? {
                  sections: [{ id: "station", label: "Station" }],
                  canCreate: true,
                  create: () => new Promise(() => {}),
                  load: loadPages,
                }
              : undefined
          }
        />
      )}
    </MemoryRouter>
  );
}
