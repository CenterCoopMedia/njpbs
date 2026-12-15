"use strict";

// The development values match the existing dev publication and preview
// contracts. Selecting a target never provisions it or changes admission.
const TARGETS = Object.freeze({
  production: Object.freeze({
    environment: "production",
    projectId: "njpbs-site",
    workerName: "njpbs-production",
    origin: "https://njpbs.org",
    publisherWorker: "njpbs-cms-publisher",
    publisherOrigin: "https://publisher-health.njpbs.org",
    serializerId: "cloudflare-publisher",
    publicationBucket: "njpbs-cms-publication",
    previewBucket: "njpbs-cms-previews",
    backgroundBucket: "njpbs-public-artifacts",
  }),
  development: Object.freeze({
    environment: "development",
    projectId: "njpbs-site-dev",
    workerName: "template-dev-public",
    origin: "https://dev-public.example.org",
    publisherWorker: "njpbs-dev-cms-publisher",
    publisherOrigin: "https://dev-publisher-health.njpbs.org",
    serializerId: "cloudflare-dev-publisher",
    publicationBucket: "njpbs-dev-cms-publication",
    previewBucket: "template-dev-cms-previews",
    backgroundBucket: "njpbs-dev-public-artifacts",
  }),
});

function publicationTarget(environment = "production") {
  if (!Object.hasOwn(TARGETS, environment)) throw new Error("Invalid publication environment");
  return TARGETS[environment];
}
// The target this Functions deployment publishes to. The local Functions emulator names its
// environment "emulator", which is no target; a demo database on a loopback emulator uses the
// production-shaped contract, as the no-build tests do (#1537). A real project's invalid
// name is never normalized into production.
// config-input: CMS_DEPLOYMENT_ENVIRONMENT
function deploymentPublicationTarget(firestore, env = process.env) {
  const environment = env.CMS_DEPLOYMENT_ENVIRONMENT ?? "production";
  const localEmulator =
    environment === "emulator" &&
    /^demo-[a-z0-9-]+$/.test(firestore?.projectId ?? "") &&
    /^127\.0\.0\.1:\d+$/.test(env.FIRESTORE_EMULATOR_HOST ?? "");
  return publicationTarget(localEmulator ? "production" : environment);
}
function assertPublicationTarget(value) {
  const expected = publicationTarget(value?.environment);
  if (
    !value ||
    Object.keys(value).length !== Object.keys(expected).length ||
    Object.keys(expected).some((key) => value[key] !== expected[key])
  ) {
    throw new Error("Refusing a mixed publication target");
  }
  return expected;
}
function assertPublicationDatabase(firestore, target) {
  const expected = assertPublicationTarget(target);
  if (firestore?.projectId !== expected.projectId) throw new Error("Refusing a mixed publication database");
}
function publicationPostCacheTag(target, slug) {
  const expected = assertPublicationTarget(target);
  const { isPostRouteSlug, isSpanishPostSlug } = require("./post-slug-contract");
  if (!isPostRouteSlug(slug) || slug.length > 1000) {
    throw new Error("Invalid Post cache route");
  }
  const prefix = expected.environment === "development" ? "njpbs-dev" : "njpbs";
  return isSpanishPostSlug(slug) ? `${prefix}-es-post-${slug.slice(3)}` : `${prefix}-post-${slug}`;
}
module.exports = {
  publicationTarget,
  deploymentPublicationTarget,
  assertPublicationTarget,
  assertPublicationDatabase,
  publicationPostCacheTag,
};
