import targets, { type PublicationTarget } from "../functions/lib/publication-target.js";
import {
  accessToken,
  decodeFields,
  jsonResponse,
  readDuePreparations,
  readReservedHomeBuilds,
  readUnfinishedOutputs,
} from "./pending-work";

/** The update time that Firestore gives each record, or null for a record that does not exist. */
export type Versions = Record<string, string | null>;
/** A full work check that found nothing to do and nothing that waits for a retry. */
export type SettledWork = { commitSha: string; contextDigest: string; until: number; versions: Versions };

export const CONTEXT_PATH = "system/publicDeployment/contexts/public";
/** Every transaction that adds a withdrawal counts it in the public context: Posts, Pages and records in
 * withdrawalRevision, a record removed during a pause in deferredRecordRemovals. */
export const WITHDRAWAL_FIELDS = ["withdrawalRevision", "deferredRecordRemovals"];
export function withdrawalCount({
  withdrawalRevision = 0,
  deferredRecordRemovals = {},
}: {
  withdrawalRevision?: number;
  deferredRecordRemovals?: Record<string, number>;
}): string {
  return JSON.stringify([withdrawalRevision, Object.entries(deferredRecordRemovals).sort()]);
}
// These decide which release and which record families a list accepts. A release can also return a Post to a static copy.
const CATALOG_PATHS = [
  "system/publicDeployment",
  "system/cmsPublicationRuntime",
  "system/publicDeployment/noBuildRecordFamilies/current",
];

/** Names the state that a stored withdrawal list covers. A publication without a withdrawal keeps it. Null when a part
 * is unknown. */
export function withdrawalMark(commitSha: string, versions: Versions, count = versions.withdrawals): string | null {
  const parts = CATALOG_PATHS.map((path) => versions[path]);
  return count && !parts.includes(undefined as never) ? [commitSha, count, ...parts].join(" ") : null;
}

/** One request for the small records that move when there is something to do. */
export async function readPublicationVersions(
  options: { account: string; target: PublicationTarget; settled?: SettledWork },
  request: typeof fetch = fetch,
): Promise<Versions> {
  const target = targets.assertPublicationTarget(options.target);
  const root = `projects/${target.projectId}/databases/(default)/documents/`;
  const paths = [...new Set([CONTEXT_PATH, ...CATALOG_PATHS, ...Object.keys(options.settled?.versions ?? {})])];
  const token = await accessToken(options.account, request, target.projectId);
  const rows = await jsonResponse(
    await request(`https://firestore.googleapis.com/v1/${root.slice(0, -1)}:batchGet`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        documents: paths.map((path) => root + path),
        mask: { fieldPaths: ["schemaVersion", ...WITHDRAWAL_FIELDS] },
      }),
    }),
  );
  const versions: Versions = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = row?.found?.name ?? row?.missing;
    const version = row?.found ? row.found.updateTime : null;
    if (typeof name === "string" && (version === null || typeof version === "string"))
      versions[name.slice(root.length)] = version;
    if (name === root + CONTEXT_PATH && row?.found)
      versions.withdrawals = withdrawalCount(decodeFields(row.found.fields ?? {}));
  }
  if (paths.some((path) => versions[path] === undefined)) throw new Error("Cloud publication versions are incomplete");
  return versions;
}

/** True while no record of the settled check changed, its next refresh is not due and no retry reopened work. */
export async function workStillSettled(
  options: { account: string; commitSha: string; target: PublicationTarget; settled: SettledWork; versions: Versions },
  request: typeof fetch = fetch,
): Promise<boolean> {
  const { settled, versions, target } = options;
  if (
    settled.commitSha !== options.commitSha ||
    !(Date.now() < settled.until) ||
    Object.entries(settled.versions).some(([path, version]) => versions[path] !== version)
  )
    return false;
  // A staff retry can reopen an output or a preparation without a write to the records above.
  const documents = `https://firestore.googleapis.com/v1/projects/${target.projectId}/databases/(default)/documents`;
  const headers = { Authorization: `Bearer ${await accessToken(options.account, request, target.projectId)}` };
  const open = await Promise.all([
    readUnfinishedOutputs(documents, headers, request),
    readDuePreparations(documents, headers, settled.contextDigest, request),
    readReservedHomeBuilds(documents, headers, request),
  ]);
  return open.every((rows) => rows.length === 0);
}
