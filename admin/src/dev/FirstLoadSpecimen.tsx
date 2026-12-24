import { useEffect, useRef, useState } from "react";
import { MemoryRouter } from "react-router";
import { CuezTransferWorkspace } from "../components/cuez-transfer-workspace";
import { HomeDrafts, MY_DRAFTS_QUERY } from "../components/HomeDrafts";
import { Panel } from "../components/ui/Primitives";
import type { QueueItem } from "../components/QueueList";
import type { PublishedTitles } from "../lib/publish-activity-titles";
import { QueueSurface } from "../components/QueueSurface";
import { StoryCtaSettings } from "../components/StoryCtaSettings";
import type { UsageFriction, UsageReport } from "../lib/boardwalk-usage";
import { selectLibraryRecords } from "../lib/content-library";
import type { CuezApi } from "../lib/cuez-transfers";
import { BoardwalkUsageSurface } from "../routes/BoardwalkUsageRoute";
import { createCuezFixtureApi } from "./cuez-fixtures";

export type FirstLoadPage = "drafts" | "queue" | "storydesk" | "usage" | "story-ctas";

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

function QueueFirstLoad({ jobs, titles, delayed }: { jobs: QueueItem[]; titles: PublishedTitles; delayed: Delayed }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    // The layout shift check watches for one delay, so the first read ends early and the second ends on it.
    if (!new URLSearchParams(window.location.search).has("delay")) return;
    const first = window.setTimeout(() => setStep((step) => Math.max(step, 1)), 300);
    void delayed(async () => 2)().then(setStep);
    return () => window.clearTimeout(first);
    // The two reads run once, as the page's reads do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    // The page margin, so the badges have the width that they have in Boardwalk.
    <div style={{ paddingInline: "var(--page-margin, 16px)" }}>
      <QueueSurface
        publishItems={step ? jobs : []}
        // The titles arrive after the rows, as they do in Boardwalk.
        publishedTitles={step < 2 ? { found: new Map(), loading: new Set(titles.found.keys()) } : titles}
        publishLoading={step === 0}
        publishError={null}
        publishRecoveryLoading={step === 1}
        publishRecoveryCount={step < 2 ? 0 : 420}
        onPublishRefresh={() => {}}
      />
    </div>
  );
}

const NOW = Date.parse("2026-12-22T15:00:00Z");
const DRAFTS = selectLibraryRecords(
  [
    "School budget vote",
    "What the new shore erosion rules mean for towns between Sandy Hook and Cape May",
    "Transit fares",
    "Storm recovery fund",
    "Election night results",
  ].map((title, index) => ({
    id: `sample-draft-${index}`,
    kind: "post" as const,
    status: "draft" as const,
    title,
    version: 1,
    updatedAt: new Date(NOW - (40 - index) * 86_400_000).toISOString(),
    updatedBy: "sample-user",
  })),
  MY_DRAFTS_QUERY,
  "sample-user",
);
const loadDraftsNow = async () => DRAFTS;

// A second visit to Home. The first visit is a hidden copy of the same width, which stores the list height.
function DraftsFirstLoad({ delayed }: { delayed: Delayed }) {
  const [visited, setVisited] = useState(false);
  const [loadLate] = useState(() => delayed(loadDraftsNow));
  const first = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const copy = first.current;
    if (!copy) return;
    const observer = new MutationObserver(() => {
      if (copy.querySelector("li")) setVisited(true);
    });
    observer.observe(copy, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return (
    <div className="newsroom-side-stack" style={{ position: "relative" }}>
      {visited ? (
        <>
          <HomeDrafts loadDrafts={loadLate} now={() => NOW} />
          <Panel tone="soft">
            <h3>Your work</h3>
            <p>This panel stays in its place when the drafts arrive.</p>
          </Panel>
        </>
      ) : (
        <div ref={first} style={{ position: "absolute", insetInline: 0, visibility: "hidden" }}>
          <HomeDrafts loadDrafts={loadDraftsNow} now={() => NOW} />
        </div>
      )}
    </div>
  );
}

const neverSaved = () => new Promise<never>(() => {});

type Delayed = <A extends unknown[], T>(load: (...args: A) => Promise<T>) => (...args: A) => Promise<T>;

export function FirstLoadSpecimen({
  page,
  delayed,
  jobs,
  titles,
}: {
  page: FirstLoadPage;
  /** Holds a read for the gallery's `delay` time. */
  delayed: Delayed;
  jobs: QueueItem[];
  titles: PublishedTitles;
}) {
  const [api] = useState<CuezApi>(() => {
    const ready = createCuezFixtureApi();
    return {
      ...ready,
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
  const [loadStoryCtas] = useState(() =>
    delayed(async () => ({ success: true as const, found: false as const, id: "story-ctas", settings: null })),
  );
  return (
    <MemoryRouter>
      {page === "drafts" ? (
        <DraftsFirstLoad delayed={delayed} />
      ) : page === "storydesk" ? (
        <CuezTransferWorkspace api={api} />
      ) : page === "story-ctas" ? (
        <StoryCtaSettings load={loadStoryCtas} save={neverSaved} publish={neverSaved} />
      ) : page === "usage" ? (
        <BoardwalkUsageSurface load={loadUsage} />
      ) : (
        <QueueFirstLoad jobs={jobs} titles={titles} delayed={delayed} />
      )}
    </MemoryRouter>
  );
}
