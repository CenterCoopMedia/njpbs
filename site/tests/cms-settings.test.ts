import { describe, expect, it } from "vitest";
import {
  PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID,
  cmsSettingsSchemaFor,
  currentCmsSettingsSchemaFor,
  projectPublishedCmsSettings,
  separateHomepageBannerContent,
  validateCmsSettingsValues,
} from "../../packages/content-core/src/cms-settings";

// Bounds and URL semantics from the approved #4362 contract.
describe("NJ Decides banner exclusions", () => {
  const schema = currentCmsSettingsSchemaFor(PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID)!;
  const withElection = (fields: Record<string, unknown>) => ({
    njDecides: true,
    standard: { enabled: false, message: "" },
    election: { enabled: true, message: "", ...fields },
  });
  it.each(
    [
      undefined,
      [],
      ["/", "/election/", "/posts/election-guide/"],
      Array.from({ length: 50 }, (_, i) => `/page-${i}/`),
      ["/" + "a".repeat(510) + "/"],
    ].map((excludedPaths) => ({ excludedPaths })),
  )("admits an absent or bounded canonical selection", ({ excludedPaths }) => {
    const values = withElection(excludedPaths ? { excludedPaths } : {});
    expect(validateCmsSettingsValues(schema, values)).toBeNull();
  });
  it.each(
    [
      ["/", "/"],
      Array.from({ length: 51 }, (_, i) => `/page-${i}/`),
      ["/" + "a".repeat(511) + "/"],
      ["https://njpbs.org/"],
      ["//example.org/"],
      ["/page/?q=1"],
      ["/page/#heading"],
      ["/posts/*/"],
      ["/../"],
      ["/page%2fother/"],
      ["/Page/"],
      ["/missing-slash"],
      [null],
    ].map((paths) => ({ paths })),
  )("rejects unsafe, duplicate or excessive selections", ({ paths }) => {
    const values = withElection({ excludedPaths: paths });
    expect(validateCmsSettingsValues(schema, values)).toMatch(/excludedPaths/);
  });
  it.each([null, "/", 1, {}].map((excludedPaths) => ({ excludedPaths })))(
    "rejects a non-list exclusion value",
    ({ excludedPaths }) => {
      const values = withElection({ excludedPaths });
      expect(validateCmsSettingsValues(schema, values)).toMatch(/excludedPaths/);
    },
  );
  it("keeps the old published banner readable while a newer draft is saved", () => {
    const values = { enabled: true, message: "Vote", njDecides: true };
    const published = { schemaVersion: 2, values, sourceVersion: 1, publishedAt: "2026-10-29T12:00:00.000Z" };
    const oldCatalog = {
      [PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID]: {
        currentVersion: 2,
        versions: {
          1: cmsSettingsSchemaFor(PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID, 1)!,
          2: cmsSettingsSchemaFor(PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID, 2)!,
        },
      },
    };
    const document = { schemaVersion: 3, version: 2, values: { ...values, excludedPaths: ["/"] }, published };
    expect(
      projectPublishedCmsSettings({ documentId: PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID, schemas: oldCatalog, document }),
    ).toEqual(published);
    expect(() =>
      projectPublishedCmsSettings({
        documentId: PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID,
        schemas: oldCatalog,
        document: {
          ...document,
          published: { ...published, schemaVersion: 3, sourceVersion: 2, values: document.values },
        },
      }),
    ).toThrow(/schema is not available/);
  });
});

it("keeps unpublished election details from a legacy standard draft when restoring election copy", () => {
  const published = {
    njDecides: true,
    enabled: true,
    message: "Election coverage",
    linkLabel: "Results",
    linkHref: "/results/",
    liveLabel: "Live",
    startsAt: "2026-11-03T23:00:00.000Z",
    endsAt: "2026-11-04T04:00:00.000Z",
    excludedPaths: ["/results/"],
  };
  const draft = { enabled: true, message: "Homepage update", endsAt: "2026-11-04T06:00:00.000Z", excludedPaths: [] };
  expect(separateHomepageBannerContent(draft, published)).toEqual({
    njDecides: false,
    standard: { enabled: true, message: "Homepage update" },
    election: {
      enabled: true,
      message: "Election coverage",
      linkLabel: "Results",
      linkHref: "/results/",
      endsAt: draft.endsAt,
      excludedPaths: [],
    },
  });
});
