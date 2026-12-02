import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { PUBLIC_GONE_BRANCH_HEADER } from "./public-gone";

export type ReadAbsence = (path: string) => Promise<boolean>;
const OWNER_READ_MS = 1_500;

/** The current content record decides before any older copy. When it cannot
 * be read, the copy's durable withdrawal checks decide alone. */
export async function unlessWithdrawn(path: string, readAbsence: ReadAbsence | undefined,
  readCopy: () => Promise<Response>): Promise<Response> {
  if (!readAbsence) return readCopy();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const absence = Promise.race([readAbsence(path), new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Current public owner is unavailable")), OWNER_READ_MS);
  })]).catch(() => false).finally(() => clearTimeout(timer));
  const [absent, copy] = await Promise.all([absence, readCopy()]);
  if (!absent || copy.status === 410) return copy;
  void copy.body?.cancel().catch(() => {});
  return new Response(null, { status: 410, headers: { ...SECURITY_HEADER_BASELINE, "cache-control": "no-store",
    "x-njpbs-content-source": "current-owner-withdrawal", [PUBLIC_GONE_BRANCH_HEADER]: "current-owner",
    "x-robots-tag": "noindex, nofollow" } });
}
