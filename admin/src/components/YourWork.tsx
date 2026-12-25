import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { isPublicPageId } from "../../../packages/content-core/src/public-pages";
import { isRetiredRecordKind } from "../../../packages/content-core/src/record-kinds";
import { usageActionCollector } from "../lib/boardwalk-usage";
import { DEFAULT_CONTENT_QUERY } from "../lib/content-query";
import { publicSiteUrl } from "../lib/dev-origins";
import { listOriginState } from "../lib/editor-back";
import type { FileWorkRow, StoryWorkRow, YourWorkResponse } from "../lib/functions";
import { mediaPermalink } from "../lib/media-permalink";
import {
  contentLibraryPath,
  editPagePath,
  editRecordPath,
  mediaImagesPath,
  mediaLibraryPath,
  mediaVideosPath,
  publishQueuePath,
} from "../lib/routes";
import { useStoredState } from "../lib/use-stored-state";
import { Icon, type IconName } from "./ui/Icon";
import { Button, buttonClassName, InlineMessage, Panel } from "./ui/Primitives";
import { SkeletonBlock, SkeletonRegion, SkeletonText } from "./ui/Skeleton";
import "./YourWork.css";

// "Your work" on Home (#2010): the person's own uploads, transcripts, drafts and stories.
//
// - It loads after the rest of Home, so Home does not wait for it, and it fails alone.
// - It keeps its place. The wait draws the groups this person had last time, and the space the
//   wait took stays until the window changes size, so nothing below moves.
// - Stories that are not live take at most two rows. A button in the heading, which costs no
//   height, opens the others in the card.
// - It only reports. Nothing here is needed to do a task, and nothing takes focus by itself.

type GroupId = "files" | "drafts" | "published";
const GROUP_IDS: readonly GroupId[] = ["files", "drafts", "published"];
const ROWS = 4;
/** Rows in each group last time, and the height they took at that window width. */
interface Shape {
  rows: number[];
  width: number;
  height: number;
}
const FIRST_VISIT: Shape = { rows: [ROWS, ROWS, ROWS], width: 0, height: 0 };

function parseShape(raw: string | null): Shape {
  try {
    const value = JSON.parse(raw ?? "") as Shape;
    const whole = (number: unknown, max: number) =>
      Number.isInteger(number) && Number(number) >= 0 && Number(number) <= max;
    if (
      Array.isArray(value.rows) &&
      value.rows.length === GROUP_IDS.length &&
      value.rows.every((count) => whole(count, ROWS)) &&
      whole(value.width, 10_000) &&
      whole(value.height, 2_000)
    )
      return value;
  } catch {
    // An unreadable note is the same as a first visit.
  }
  return FIRST_VISIT;
}

type State = { status: "loading" } | { status: "error" } | { status: "ready"; work: YourWorkResponse };

const dayNumber = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
const localDay = (date: Date) => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;

/** "1:58 PM" today, "yesterday", then "Dec 21". `at` gives the word that goes before each in a sentence. */
function when(value: string | null, now: Date, { at = false, time = false } = {}): string {
  const date = new Date(value ?? "");
  if (Number.isNaN(date.getTime())) return "";
  const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(date);
  const days = dayNumber(now) - dayNumber(date);
  if (days === 0) return at ? `at ${clock}` : clock;
  if (days === 1) return "yesterday";
  const day = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
  return `${at ? "on " : ""}${day}${time ? `, ${clock}` : ""}`;
}
const after = (text: string, detail: string) => (detail ? `${text}, ${detail}` : text);

interface RowView {
  id: string;
  title: string;
  to?: string;
  icon: IconName;
  tone?: "good" | "wait" | "fault";
  text: string;
  action?: { label: string; to?: string; href?: string };
}

function fileView(row: FileWorkRow, now: Date): RowView {
  const base = { id: row.id, title: row.title };
  if (row.kind === "upload") {
    const to = mediaVideosPath(row.sourceId);
    return row.state === "upload_stopped"
      ? {
          ...base,
          to,
          icon: "upload",
          tone: "fault",
          text: `The upload stopped ${when(row.at, now, { at: true })}.`,
          action: { label: "Choose the file again", to },
        }
      : {
          ...base,
          to,
          icon: "upload",
          text: `${after("Upload not finished", `started ${when(row.at, now)}`)}.`,
          action: { label: "Open uploads", to },
        };
  }
  const to = mediaPermalink(row.kind === "image" ? mediaImagesPath() : mediaVideosPath(row.sourceId), row.id);
  switch (row.state) {
    case "transcript_ready":
      return {
        ...base,
        to,
        icon: "check",
        tone: "good",
        text: after("Transcript ready", `requested ${when(row.at, now)}`),
      };
    case "transcript_started":
      return { ...base, to, icon: "activity", tone: "wait", text: after("Transcript started", when(row.at, now)) };
    case "transcript_failed":
      return {
        ...base,
        to,
        icon: "info",
        tone: "fault",
        text: "The transcript did not finish.",
        action: { label: "Open the video", to },
      };
    default: {
      const text = after("Uploaded", when(row.at, now));
      return row.canRequestTranscript
        ? { ...base, to, icon: "check", tone: "good", text: `${text}.`, action: { label: "Ask for a transcript", to } }
        : { ...base, to, icon: "check", tone: "good", text };
    }
  }
}

function editorPath({ kind, id }: StoryWorkRow): string | undefined {
  if (kind === "page") return isPublicPageId(id) ? editPagePath(id) : undefined;
  return isRetiredRecordKind(kind) ? undefined : editRecordPath(kind, id);
}

function storyView(row: StoryWorkRow, now: Date, canViewPublishActivity: boolean): RowView {
  const to = editorPath(row);
  const base = { id: row.id, title: row.title, to };
  switch (row.state) {
    case "scheduled": {
      const due = Date.parse(row.at ?? "") > now.getTime();
      return {
        ...base,
        icon: "calendar",
        tone: "wait",
        text: `${due ? "Goes live" : "Was set to go live"} ${when(row.at, now, { at: true, time: true })}`,
      };
    }
    case "approved":
      return { ...base, icon: "file", text: after("Approved", `edited ${when(row.at, now)}`) };
    case "draft":
      if (row.scheduleFailedAt)
        return {
          ...base,
          icon: "info",
          tone: "fault",
          // The row has space for one line. The editor shows the reason.
          text: row.schedulePlannedFor
            ? `${after("Did not go live", `planned for ${when(row.schedulePlannedFor, now)}`)}.`
            : "Did not go live.",
          ...(to ? { action: { label: "See why", to } } : {}),
        };
      return { ...base, icon: "file", text: after("Draft", `edited ${when(row.at, now)}`) };
    case "not_live": {
      const text = after(row.update ? "Update not live yet" : "Not live yet", `sent ${when(row.at, now)}`);
      if (!row.fault) return { ...base, icon: "activity", tone: "wait", text };
      const why = canViewPublishActivity ? publishQueuePath() : to;
      return {
        ...base,
        icon: "info",
        tone: "fault",
        text: `${text}.`,
        ...(why ? { action: { label: "See why", to: why } } : {}),
      };
    }
    case "live": {
      const text = after("Live", `published ${when(row.at, now)}`);
      return row.path
        ? {
            ...base,
            icon: "check",
            tone: "good",
            text: `${text}.`,
            action: { label: "Open the page", href: publicSiteUrl(row.path) },
          }
        : { ...base, icon: "check", tone: "good", text };
    }
    default:
      return { ...base, icon: "file", text: after("Published", when(row.at, now)) };
  }
}

const GROUPS: Record<GroupId, { title: string; all: string; to: string }> = {
  files: { title: "Uploads and transcripts", all: "Open the media library", to: mediaLibraryPath() },
  drafts: {
    title: "Drafts and scheduled",
    all: "Open my drafts and scheduled stories",
    to: contentLibraryPath({ ...DEFAULT_CONTENT_QUERY, ownerMode: "me", statuses: ["draft", "approved", "scheduled"] }),
  },
  published: {
    title: "Published lately",
    all: "Open my published stories",
    to: contentLibraryPath({ ...DEFAULT_CONTENT_QUERY, ownerMode: "me", statuses: ["published"] }),
  },
};

function Group({ id, more, children }: { id: GroupId; more?: ReactNode; children: ReactNode }) {
  const group = GROUPS[id];
  return (
    <Panel className="your-work-group" role="group" aria-labelledby={`your-work-${id}`}>
      <div className="your-work-group-heading">
        <h4 id={`your-work-${id}`}>{group.title}</h4>
        {more}
        <Link
          aria-label={group.all}
          className={buttonClassName("ghost", "standard", "action-control action-control-icon")}
          title={group.all}
          to={group.to}
        >
          <Icon name="arrow-right" />
        </Link>
      </div>
      {children}
    </Panel>
  );
}

function Row({ row }: { row: RowView }) {
  const origin = listOriginState(useLocation());
  const { action } = row;
  // The visible words come first in the name, and the title tells rows with the same action apart.
  const actionName = action ? `${action.label}: ${row.title}` : undefined;
  return (
    <li data-tone={row.tone}>
      <Icon name={row.icon} />
      <div>
        {row.to ? (
          <Link className="your-work-title" state={origin} title={row.title} to={row.to}>
            {row.title}
          </Link>
        ) : (
          <span className="your-work-title" title={row.title}>
            {row.title}
          </span>
        )}
        <span className="your-work-state">
          <span>{row.text}</span>
          {action?.href ? (
            <a aria-label={actionName} href={action.href} rel="noreferrer" target="_blank">
              {action.label}
            </a>
          ) : action?.to ? (
            <Link aria-label={actionName} state={origin} to={action.to}>
              {action.label}
            </Link>
          ) : null}
        </span>
      </div>
    </li>
  );
}

function WorkSkeleton({ rows }: { rows: number[] }) {
  if (rows.every((count) => count === 0))
    return (
      <SkeletonRegion label="Loading your work">
        <p className="your-work-empty">
          <SkeletonText width="24rem" />
        </p>
      </SkeletonRegion>
    );
  return (
    <SkeletonRegion label="Loading your work">
      <div className="your-work-groups">
        {GROUP_IDS.map((id, index) =>
          rows[index] ? (
            <Panel className="your-work-group" key={id}>
              <div className="your-work-group-heading">
                <h4>{GROUPS[id].title}</h4>
                <span className="your-work-arrow-space" />
              </div>
              <ul>
                {Array.from({ length: rows[index] }, (_, row) => (
                  <li key={row}>
                    <SkeletonBlock width={18} height={18} radius="control" />
                    <div>
                      <span className="your-work-title">
                        <SkeletonText width={row % 2 ? "58%" : "76%"} />
                      </span>
                      <span className="your-work-state">
                        <SkeletonText width="9rem" />
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null,
        )}
      </div>
    </SkeletonRegion>
  );
}

export interface YourWorkProps {
  /** False while the rest of Home still loads. */
  start: boolean;
  /** Changes after an action elsewhere on Home, so the list reads again without a new wait. */
  refresh?: number;
  userId: string;
  canViewPublishActivity: boolean;
  loadYourWork: () => Promise<YourWorkResponse>;
  now?: () => Date;
}

const sameText = (value: string) => value;
const asText = (raw: string | null) => raw ?? "";

export function YourWork({
  start,
  refresh = 0,
  userId,
  canViewPublishActivity,
  loadYourWork,
  now = () => new Date(),
}: YourWorkProps) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [allNotLive, setAllNotLive] = useState(false);
  const opened = useRef(false);
  const [shape, saveShape] = useStoredState(`njpbs-admin-your-work-shape:${userId}`, parseShape, JSON.stringify);
  const [lastUsed, saveLastUsed] = useStoredState(`njpbs-admin-your-work-used:${userId}`, asText, sameText);
  const [waiting] = useState(shape);
  const [held, setHeld] = useState<number | undefined>(
    waiting.width === window.innerWidth && waiting.height ? waiting.height : undefined,
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const counted = useRef(false);
  function showAllNotLive(open: boolean) {
    opened.current = open;
    setAllNotLive(open);
  }
  // Another part of Home can load again later. That does not start this list again.
  const [begun, setBegun] = useState(start);
  if (start && !begun) setBegun(true);

  useEffect(() => {
    if (!begun) return;
    let cancelled = false;
    const finish = (next: State) => {
      if (cancelled) return;
      // Keep the space the wait took, whatever comes into it, but not the space of a card the person opened.
      setHeld(opened.current ? undefined : body.current?.offsetHeight || undefined);
      if (next.status === "ready" && !next.work.moreNotLive?.length) showAllNotLive(false);
      // A list that is already on screen stays when a later read fails.
      setState((shown) => (next.status === "error" && shown.status === "ready" ? shown : next));
    };
    loadYourWork()
      .then((work) => {
        const read = GROUP_IDS.some((id) => work[id] !== null);
        finish(read ? { status: "ready", work } : { status: "error" });
      })
      .catch(() => finish({ status: "error" }));
    return () => {
      cancelled = true;
    };
  }, [attempt, begun, loadYourWork, refresh]);

  useEffect(() => {
    let width = window.innerWidth;
    const release = () => {
      // A phone changes only its height when the address bar hides.
      if (window.innerWidth === width) return;
      width = window.innerWidth;
      setHeld(undefined);
    };
    window.addEventListener("resize", release);
    return () => window.removeEventListener("resize", release);
  }, []);

  const work = state.status === "ready" ? state.work : null;
  const hasRows = work !== null && GROUP_IDS.some((id) => work[id]?.length);

  useLayoutEffect(() => {
    // A group that could not be read keeps the earlier note, and so does a card the person opened:
    // the next visit starts with it closed.
    if (!work || allNotLive || GROUP_IDS.some((id) => work[id] === null)) return;
    saveShape({
      rows: GROUP_IDS.map((id) => Math.min(work[id]?.length ?? 0, ROWS)),
      width: window.innerWidth,
      height: Math.min(content.current?.offsetHeight ?? 0, 2_000),
    });
  }, [allNotLive, saveShape, work]);

  useEffect(() => {
    if (!hasRows || counted.current) return;
    counted.current = true;
    usageActionCollector()("home.work.view");
  }, [hasRows]);

  function countUse() {
    const record = usageActionCollector();
    const today = localDay(now());
    record("home.work.open");
    if (lastUsed && lastUsed !== today) record("home.work.return");
    if (lastUsed !== today) saveLastUsed(today);
  }

  function retry() {
    setState({ status: "loading" });
    setAttempt((value) => value + 1);
    // The button goes away, so focus moves to a place that stays.
    heading.current?.focus();
  }

  const at = now();
  const moreNotLive = work?.moreNotLive ?? [];
  const groupContent = (id: GroupId): ReactNode => {
    const listed = work?.[id];
    const rows = listed && id === "published" && allNotLive ? [...listed, ...moreNotLive] : listed;
    if (rows === null)
      return (
        <div className="your-work-unread">
          <p>This list could not be loaded.</p>
          <Button onClick={retry}>Try again</Button>
        </div>
      );
    if (!rows?.length) return null;
    return (
      <ul>
        {rows.map((row) => (
          <Row
            key={`${row.kind}:${row.id}`}
            row={
              id === "files"
                ? fileView(row as FileWorkRow, at)
                : storyView(row as StoryWorkRow, at, canViewPublishActivity)
            }
          />
        ))}
      </ul>
    );
  };

  return (
    <section
      aria-labelledby="your-work"
      className="your-work"
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("a")) countUse();
      }}
    >
      <h3 id="your-work" ref={heading} tabIndex={-1}>
        Your work
      </h3>
      <div ref={body} style={{ minHeight: held }}>
        <div ref={content}>
          {state.status === "loading" ? <WorkSkeleton rows={waiting.rows} /> : null}
          {state.status === "error" ? (
            <InlineMessage tone="error" title="Your work could not be loaded">
              <span>The rest of Home is not affected.</span>
              <Button onClick={retry}>Try loading your work again</Button>
            </InlineMessage>
          ) : null}
          {work && (hasRows || GROUP_IDS.some((id) => work[id] === null)) ? (
            <div className="your-work-groups">
              {GROUP_IDS.map((id) => {
                const inside = groupContent(id);
                return inside ? (
                  <Group
                    id={id}
                    key={id}
                    more={
                      id === "published" && moreNotLive.length ? (
                        <Button
                          aria-expanded={allNotLive}
                          className="your-work-more"
                          onClick={() => {
                            showAllNotLive(!allNotLive);
                            // The person changes the height here, so no earlier height is kept.
                            setHeld(undefined);
                          }}
                          size="standard"
                          variant="ghost"
                        >
                          {allNotLive ? "Show fewer" : `${moreNotLive.length} more not live`}
                        </Button>
                      ) : null
                    }
                  >
                    {inside}
                  </Group>
                ) : null;
              })}
            </div>
          ) : null}
          {work && GROUP_IDS.every((id) => work[id]?.length === 0) ? (
            <p className="your-work-empty">Your uploads, drafts and published stories will show here.</p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
