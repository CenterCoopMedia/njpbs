// A step whose failure can follow from an earlier one. On development it still runs, so one run shows every fault.
// Production skips it: a new Admin or API must not go live over handlers that failed to deploy, and a new
// renderer or Studio connector must not go live over old Functions (Nov. 25, 2026: previews answered 503 for hours).
export const after = {
  render: ["install"],
  "functions-build": ["install", "render"],
  seed: ["install"],
  firebase: ["install", "functions-build", "seed"],
  "event-grants": ["firebase"],
  "media-discovery": ["install", "firebase"],
  "cms-api": ["render", "install", "firebase"],
  "functions-smoke": ["functions-build", "firebase", "cms-api"],
  renderer: ["install", "render", "firebase"],
  studio: ["install", "firebase"],
  "admin-build": ["install", "render"],
  "admin-deploy": ["admin-build", "firebase", "media-discovery", "cms-api", "functions-smoke"],
  "admin-shell": ["install", "admin-build", "admin-deploy"],
  "functions-retirement": ["firebase", "cms-api", "admin-deploy"],
  smoke: ["firebase", "cms-api", "renderer", "admin-deploy", "seed"],
};

/**
 * The failed steps that stop `name` from running. The smoke always runs: it reports what it meets.
 * admin-shell waits until the live Admin names this commit. After a failed Admin build or deploy that wait has no
 * end, so development does not run it either.
 */
export function blockedBy(name, failed, dev) {
  return (dev && name !== "admin-shell") || name === "smoke"
    ? []
    : (after[name] ?? []).filter((step) => failed.includes(step));
}

// A step that deletes runs only after these steps succeeded in the same run, also on development and when selected alone:
// otherwise its targets (a fresh clone lacks the generated cloud wake exports) or the live Functions may not be this
// commit's, or the previous CMS API or Admin (admin-deploy alone uploads an older build) still calls a handler it deletes.
const needsInRun = {
  "functions-retirement": ["functions-build", "firebase", "cms-api", "admin-build", "admin-deploy"],
};

/** The steps that had to succeed earlier in this run for `name`, and did not. `done` names this run's successful steps. */
export function missingInRun(name, done) {
  return (needsInRun[name] ?? []).filter((step) => !done.includes(step));
}
