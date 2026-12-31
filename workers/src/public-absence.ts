import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { WITHDRAWAL_UNKNOWN_HEADER } from "./durable-post-withdrawals";
import { PUBLIC_GONE_BRANCH_HEADER } from "./public-gone";
import { withUnavailableReason } from "./public-unavailable-reason";

export type ReadAbsence = (path: string) => Promise<boolean>;
/** Ends only a check that never returns (#2624). The answer of the check is the signal, and a stalled call sends none.
 * The number is the 10 s that every other read of the same Function has for a cold start; no stall has been measured.
 * cms-api ends its own call later, so a stall ends here and is never taken for a failed CMS. */
const OWNER_STALL_MS = 10_000;
const DURABLE_READ_MS = 500;

async function within<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Public withdrawal read timed out")), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The current content record decides before any older copy. A reader waits for
 * that answer. A check that stalls gave no answer, so it refuses the copy. When
 * the CMS fails, the copy's durable withdrawal checks decide alone. */
export async function unlessWithdrawn(
  path: string,
  readAbsence: ReadAbsence | undefined,
  readCopy: () => Promise<Response>,
): Promise<Response> {
  if (!readAbsence) return readCopy();
  const copy = readCopy();
  copy.catch(() => {}); // Awaited below, after the owner decides.
  // A missing CMS binding throws before it returns a promise. It is an unreadable owner too.
  const absent = await within(
    Promise.resolve()
      .then(() => readAbsence(path))
      .catch(() => false),
    OWNER_STALL_MS,
  ).catch(() => null);
  if (absent === null) {
    console.warn("public-absence-read-stalled", { path });
    void copy.then((late) => late.body?.cancel()).catch(() => {});
    return withUnavailableReason(
      new Response(null, {
        status: 503,
        headers: {
          ...SECURITY_HEADER_BASELINE,
          "cache-control": "no-store",
          "retry-after": "1",
          "x-robots-tag": "noindex, nofollow",
          [WITHDRAWAL_UNKNOWN_HEADER]: "unknown",
        },
      }),
      "withdrawal-check-stalled",
    );
  }
  if (!absent) return copy;
  // A durable 410 carries the removal receipt. A slow or failed copy never delays the removal.
  const gone = await within(copy, DURABLE_READ_MS).catch(() => null);
  if (gone?.status === 410) return gone;
  void copy.then((late) => late.body?.cancel()).catch(() => {});
  return new Response(null, {
    status: 410,
    headers: {
      ...SECURITY_HEADER_BASELINE,
      "cache-control": "no-store",
      "x-njpbs-content-source": "current-owner-withdrawal",
      [PUBLIC_GONE_BRANCH_HEADER]: "current-owner",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}
