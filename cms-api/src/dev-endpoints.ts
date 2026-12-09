import type { CmsEndpoint } from "./config";

// The dev deploy installs every Function that production has, so dev serves every endpoint in
// ENDPOINTS except these. Each one reaches people or a live system that has no dev counterpart.
export const DEV_WITHHELD_ENDPOINTS: ReadonlySet<string> = new Set<CmsEndpoint>([
  // Cuez StoryDesk has one live newsroom workspace; its client has no dev address.
  "cmsCuezStatus",
  "cmsCuezListDestinations",
  "cmsCuezPrepareExport",
  "cmsCuezSendExport",
  "cmsCuezOperationStatus",
  "cmsCuezListImportCandidates",
  "cmsCuezPreviewImport",
  "cmsCuezConfirmImport",
  "cmsCuezRetry",
  "cmsCuezReconcile",
  // Dev identities are provisioned directly; these send staff email and Telegram notices.
  "submitStaffAccessRequest",
  "requestStaffPasswordReset",
  "decideStaffAccessRequest",
  // Dev report intake is stored-only; these queue Telegram, email and GitHub deliveries.
  "cmsNudgeBugReport",
  "cmsResolveBugReport",
]);
