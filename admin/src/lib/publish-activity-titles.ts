import { useEffect, useRef, useState } from "react";
import { postFunction } from "./functions";
import { isRecordKind } from "./content-vocab";
import { adminSettingsPath, editRecordPath } from "./routes";

// What each row of Publish activity published, in the words of the newsroom (#1731).
//
// A queue row holds the address of a record, never its title, and the browser may not read content
// itself. So the rows show at once with the kind, and the titles and the names of the people come in
// one read for all rows. A new row while the page is open asks only for the addresses that nobody has asked for yet.

/** The setting sections that publish to the site, by the id of their record. */
export const PUBLIC_SETTING_NAMES: Readonly<Record<string, string>> = {
  "public-homepage-banner": "Homepage banner",
  "nj-decides-brand": "NJ Decides brand",
  "public-underwriting": "Underwriting",
  "coverage-labels": "Coverage labels",
  "story-ctas": "Story CTAs",
  "site-navigation": "Site navigation",
  "public-site-chrome": "Header newsletter",
};

const KIND_NAMES: Readonly<Record<string, string>> = {
  post: "Story",
  article: "Story",
  page: "Page",
  event: "Event",
  program: "Program",
  sponsor: "Sponsor",
  newsletter: "Newsletter",
  setting: "Setting",
  site: "Whole site",
};

export interface PublishedTitle {
  target: string;
  kind: string | null;
  title?: string | null;
  deleted?: boolean;
}

/** `loading` has no answer yet; a record that the person may not read stays out of `found`.
    An account stands in both under `users/<id>`, with its name as the title. */
export interface PublishedTitles {
  found: ReadonlyMap<string, PublishedTitle>;
  loading: ReadonlySet<string>;
}

export const NO_TITLES: PublishedTitles = { found: new Map(), loading: new Set() };

const PEOPLE = "users/";
const TARGET = /^(cmsPosts|cmsPages)\/[A-Za-z0-9_-]{1,200}$/;
const ACCOUNT = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_TARGETS = 500;

export interface PublishedItem {
  /** The title, or the kind when there is no title to show. Empty while the title loads. */
  name: string;
  /** The kind under a title. Empty when the name already says it. */
  kind: string;
  path: string | null;
  loading: boolean;
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

/** The address whose title the server can give, or null. */
export function titleTarget(change: unknown): string | null {
  if (typeof change === "string") return TARGET.test(change) ? change : null;
  if (!change || typeof change !== "object") return null;
  const { collection, id } = change as Record<string, unknown>;
  const target = `${String(collection)}/${String(id)}`;
  return TARGET.test(target) ? target : null;
}

export function publishedItem(change: unknown, titles: PublishedTitles = NO_TITLES): PublishedItem {
  const value = (change && typeof change === "object" ? change : {}) as Record<string, unknown>;
  const target = titleTarget(change);
  const plain = { path: null, loading: false };
  if (target === null) {
    if (value.collection === "cmsSettings") {
      const id = String(value.id);
      const name = PUBLIC_SETTING_NAMES[id];
      return name
        ? { ...plain, name, kind: "Setting", path: `${adminSettingsPath()}?section=${encodeURIComponent(id)}` }
        : { ...plain, name: "Setting", kind: "" };
    }
    if (value.kind === "site") return { ...plain, name: "Whole site", kind: "" };
    const name = text(change) ?? text(value.title) ?? text(value.slug) ?? text(value.path);
    return { ...plain, name: name ?? "Site update", kind: "" };
  }
  const [collection, id] = target.split("/");
  const answer = titles.found.get(target);
  const kind = answer?.kind ?? text(value.kind) ?? (collection === "cmsPages" ? "page" : null);
  const kindName = (kind && KIND_NAMES[kind]) || "Content";
  if (answer?.deleted) return { ...plain, name: `Deleted ${kindName.toLowerCase()}`, kind: "" };
  const title = text(answer?.title) ?? text(value.title);
  if (!title && titles.loading.has(target)) return { path: null, loading: true, name: "", kind: kindName };
  if (!title) return { ...plain, name: kindName, kind: "" };
  // Only an answer from the server says that the person can open the record.
  const path = !answer
    ? null
    : collection === "cmsPages"
      ? `/content/pages/${encodeURIComponent(id)}/edit`
      : kind && isRecordKind(kind)
        ? editRecordPath(kind, id)
        : null;
  return { name: title, kind: kindName, path, loading: false };
}

/** The person of a row: the name in Boardwalk, or the address when the account has no name. */
export function publishedBy(
  item: { triggeredBy?: string | null; triggeredById?: string | null },
  titles: PublishedTitles = NO_TITLES,
): { name: string; loading: boolean } {
  const id = item.triggeredById ?? "";
  if (id.startsWith("system:")) return { name: "Automatic update", loading: false };
  const name = text(titles.found.get(`${PEOPLE}${id}`)?.title);
  if (!name && titles.loading.has(`${PEOPLE}${id}`)) return { name: "", loading: true };
  return { name: name ?? (item.triggeredBy || "Unresolved account"), loading: false };
}

export async function loadPublishedTitles(idToken: string, asked: readonly string[]): Promise<PublishedTitle[]> {
  const body = await postFunction<{
    success: true;
    titles: PublishedTitle[];
    people?: Array<{ id: string; name: string }>;
  }>("cmsListContent", idToken, {
    view: "publish_activity_titles",
    targets: asked.filter((key) => !key.startsWith(PEOPLE)),
    people: asked.flatMap((key) => (key.startsWith(PEOPLE) ? key.slice(PEOPLE.length) : [])),
  });
  if (body?.success !== true || !Array.isArray(body.titles)) throw new Error("The titles are unavailable.");
  return [
    ...body.titles.filter((entry) => typeof entry?.target === "string"),
    ...(body.people ?? []).map(({ id, name }) => ({ target: `${PEOPLE}${id}`, kind: null, title: name })),
  ];
}

/** The titles and people of these rows. A failed read leaves the kind and the address in place. */
export function usePublishedTitles(
  items: ReadonlyArray<{ changes?: unknown; triggeredById?: string | null }>,
  getIdToken: () => Promise<string>,
  attempt: number,
): PublishedTitles {
  const [found, setFound] = useState<ReadonlyMap<string, PublishedTitle>>(new Map());
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const asked = useRef(new Set<string>());
  const lastAttempt = useRef(attempt);
  const changes = items.flatMap((item) => (Array.isArray(item.changes) ? item.changes : []));
  const accounts = items.flatMap(({ triggeredById: id }) => (id && ACCOUNT.test(id) ? `${PEOPLE}${id}` : []));
  const targets = [
    ...[...new Set(changes.flatMap((change) => titleTarget(change) ?? []))].slice(0, MAX_TARGETS),
    ...[...new Set(accounts)].slice(0, MAX_TARGETS),
  ];
  const key = targets.join(" ");

  useEffect(() => {
    if (lastAttempt.current !== attempt) {
      // Refresh asks again, because a title can change. The present titles stay until then.
      lastAttempt.current = attempt;
      asked.current = new Set();
    }
    const missing = (key ? key.split(" ") : []).filter((target) => !asked.current.has(target));
    if (missing.length === 0) return;
    missing.forEach((target) => asked.current.add(target));
    void (async () => {
      try {
        const entries = await loadPublishedTitles(await getIdToken(), missing);
        // An answer from before a refresh may hold an old title, so only the present attempt counts.
        if (lastAttempt.current !== attempt) return;
        setFound((current) => {
          const next = new Map(current);
          missing.forEach((target) => next.delete(target));
          entries.forEach((entry) => next.set(entry.target, entry));
          return next;
        });
      } catch {
        // The row keeps its kind. Refresh asks again.
      } finally {
        if (lastAttempt.current === attempt) setSettled((current) => new Set([...current, ...missing]));
      }
    })();
  }, [attempt, getIdToken, key]);

  return { found, loading: new Set(targets.filter((target) => !settled.has(target))) };
}

const dayNumber = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;

/** "3:17 AM" today, "Yesterday, 3:17 AM", then "Dec 21, 3:17 AM". */
export function publishedAt(date: Date | null | undefined, now = new Date()): string {
  if (!date || Number.isNaN(date.getTime())) return "Time unavailable";
  const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(date);
  const days = dayNumber(now) - dayNumber(date);
  if (days === 0) return clock;
  if (days === 1) return `Yesterday, ${clock}`;
  const day = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
  return `${day}, ${clock}`;
}
