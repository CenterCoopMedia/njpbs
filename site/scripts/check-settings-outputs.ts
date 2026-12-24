import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import paths from "../../functions/lib/post-background-paths.js";
import scope from "../../functions/lib/settings-proof-scope.js";
import {
  PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID,
  type PublicHomepageBannerSettingsValues,
} from "../../packages/content-core/src/cms-settings";
import { authorPublicPath } from "../../packages/content-core/src/author-profiles";
import { projectAuthorSnapshot } from "../src/lib/cms-authors-loader";
import { writePublicArtifactBundle } from "../src/lib/public-artifact-bundle";
import { createPublicArtifactInventoryReceipt } from "../src/lib/public-artifact-inventory";
import { projectPublicHomepageBannerArtifact } from "../src/lib/public-homepage-banner";
import { loadSearchEncoder } from "../src/search/model";
import { context, reservation } from "../tests/fixtures/cms-preview-content";
import { runBuild } from "./build-with-production-sync.mjs";
import { familyFiles } from "./post-background-files";

// A settings publish waits only for the outputs that its changed fields can change (settings-proof-scope.js).
// This renders the site with all of those fields changed, and compares the files of each output.
const dist = fileURLToPath(new URL("../dist", import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), "njpbs-settings-outputs-"));
const publishedAt = "2026-09-11T15:00:00.000Z";

const before = {
  njDecides: false,
  standard: { enabled: false, message: "" },
  election: { enabled: true, message: "Election message" },
} satisfies PublicHomepageBannerSettingsValues;
const after = {
  ...before,
  standard: {
    enabled: true,
    message: "Second message",
    linkLabel: "Second link",
    linkHref: "/about/",
    secondLinkLabel: "Third link",
    secondLinkHref: "/watch/",
    startsAt: "2026-09-01T12:00:00.000Z",
    endsAt: "2099-09-01T12:00:00.000Z",
    backgroundColor: "#0a1f44",
    textColor: "#ffffff",
    linkColor: "#ffffff",
  },
} satisfies PublicHomepageBannerSettingsValues;

const authorId = `au_${"1".repeat(32)}`;
const authorSnapshot = {
  authorId,
  slug: "test-reporter",
  previousSlugs: [],
  displayName: "Test Reporter",
  jobTitle: "Statehouse reporter",
  bio: "Covers the Legislature.",
  photo: null,
  links: {},
  pinnedPostId: null,
  hiddenPostIds: [],
  publishedAt,
  snapshotVersion: 1,
};
const author = projectAuthorSnapshot(authorId, authorSnapshot);
assert.ok(author);

async function render(values: PublicHomepageBannerSettingsValues) {
  const published = { schemaVersion: 6, sourceVersion: 1, publishedAt, values: { ...values } };
  const banner = projectPublicHomepageBannerArtifact({
    id: PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID,
    schemaVersion: 6,
    version: 1,
    values: published.values,
    published,
  } as never);
  assert.ok(banner);
  const bundle = path.join(directory, "input.json");
  await writePublicArtifactBundle(bundle, {
    ...context,
    authors: [author!],
    settings: [banner.data],
    receipt: createPublicArtifactInventoryReceipt({
      reservation,
      pages: [],
      posts: [],
      programs: [],
      authors: [
        {
          documentId: authorId,
          sourceVersion: author!.sourceVersion,
          canonicalPath: authorPublicPath(author!.slug),
          aliases: [],
          publishedSnapshot: authorSnapshot,
        },
      ],
      settings: [
        {
          documentId: PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID,
          sourceVersion: 1,
          publishedSnapshot: banner.publishedSnapshot,
        },
      ],
    }),
  });
  const identity = { buildBatchId: reservation.buildBatchId, commitSha: reservation.commitSha };
  const images = path.join(directory, "remote-images.json");
  await writeFile(images, JSON.stringify({ schemaVersion: 1, ...identity, images: [] }));
  await runBuild({
    ...process.env,
    CMS_OFFLINE_BUILD: "1",
    PUBLIC_BUILD_BATCH_ID: identity.buildBatchId,
    PUBLIC_BUILD_COMMIT_SHA: identity.commitSha,
    PUBLIC_ARTIFACT_BATCH_MODE: "background",
    PUBLIC_POST_RENDERER_COMPILE: "0",
    PUBLIC_ARTIFACT_RETAINED_BUNDLE_PATH: bundle,
    PUBLIC_ARTIFACT_RETAINED_IMAGES_PATH: images,
    PUBLIC_ARTIFACT_INVENTORY_PATH: path.join(directory, "inventory.json"),
  });
  const files = await familyFiles(dist, paths.OUTPUTS);
  return (output: string) =>
    files
      .filter((file) => file.outputs.includes(output))
      // Pagefind gives its filter files, and the files that name them, a new name in each build (#316).
      .filter((file) => !/^\/pagefind\/(?:filter\/|pagefind-entry\.json$|pagefind\.\w+\.pf_meta$)/.test(file.path))
      .map((file) => `${file.path} ${file.digest}`)
      .sort();
}

try {
  // The renders are offline. A new cache key in CI starts without the search model.
  await (await loadSearchEncoder(false)).dispose();
  const first = await render(before);
  const changedBy = async (values: PublicHomepageBannerSettingsValues) => {
    const other = await render(values);
    return paths.OUTPUTS.filter((output) => {
      assert.ok(first(output).length, `The build has no file of ${output}`);
      return JSON.stringify(first(output)) !== JSON.stringify(other(output));
    });
  };
  const [row, ...rest] = scope.OUTPUTS_OF_FIELDS[PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID];
  assert.equal(rest.length, 0, "Each row needs renders of its own here");
  assert.deepEqual(scope.changedFields(before, after).sort(), [...row.fields].sort(), "Change every field of the row");
  assert.deepEqual(await changedBy(after), ["home", ...row.outputs], "The row names each output that changes");
  // The banner of the NJ Decides mode is on every page, so this comparison can see a change in the lists.
  const everywhere = await changedBy({ ...before, njDecides: true });
  for (const output of ["home", "listings", "authors"]) assert.ok(everywhere.includes(output), `${output} is the same`);
  console.log("Each row of the settings outputs agrees with the renders.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
