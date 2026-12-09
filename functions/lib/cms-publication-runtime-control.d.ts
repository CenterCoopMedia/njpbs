export type RuntimeIdentity = { phase: "paused" | "starting" | "ready"; commitSha: string; serializerId: string };
export type RuntimeControl = RuntimeIdentity & { schemaVersion: 1; cloud?: RuntimeIdentity };
export class CmsPublicationRuntimeControlError extends Error {
  code: "failed-precondition";
}
export function parseCmsPublicationRuntimeControl(value: unknown): RuntimeControl;
export function cloudCmsPublicationRuntimeControl(value: unknown): RuntimeIdentity;
export function assertCmsPublicationCloudAdmission(
  control: RuntimeControl | null,
  input: { commitSha: string; serializerId?: string },
): RuntimeIdentity;
export function cmsPublicationRuntimeRef(
  firestore: import("firebase-admin/firestore").Firestore,
): import("firebase-admin/firestore").DocumentReference;
export function projectCmsPublicationRuntimeControl(snapshot: {
  exists: boolean;
  data(): unknown;
}): RuntimeControl | null;
