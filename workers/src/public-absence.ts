import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { PUBLIC_GONE_BRANCH_HEADER } from "./public-gone";

export type ReadAbsence = (path: string) => Promise<boolean>;
const OWNER_READ_MS = 1_500;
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

/** The current content record decides before any older copy. When it cannot
 * be read, the copy's durable withdrawal checks decide alone. */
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
    Promise.resolve().then(() => readAbsence(path)),
    OWNER_READ_MS,
  ).catch(() => false);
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
