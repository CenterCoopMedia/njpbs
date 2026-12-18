// Functions test group: unit
import { describe, expect, it } from "vitest";
import guards from "../../functions/lib/frozen-library-publication.js";

const firestore = { doc: path => ({ path }) };
const transactionFor = documents => ({
  getAll: async (...refs) => refs.map(ref => ({ data: () => documents[ref.path] })),
});

describe("library publication after the full-site build retirement", () => {
  // Refusals name the kind, the retired build and what stays live (Jules, October 13, 2026).
  it.each([
    ["program", "Program records cannot publish or unpublish since the full-site build was retired on October 13, 2026. Live program pages stay as they are. Ask an administrator."],
    ["event", "Event records cannot publish or unpublish since the full-site build was retired on October 13, 2026. Live event pages stay as they are. Ask an administrator."],
    ["sponsor", "Use Approve to publish this Sponsor card. It has no detail page and cannot be scheduled."],
    ["newsletter", "Use Approve to publish this Newsletter card. It has no detail page and cannot be scheduled."],
  ])("refuses new %s publication with a message that names the cause", async (type, message) => {
    await expect(guards.assertRequestedLibraryPublicationAvailable({ firestore,
      transaction: transactionFor({ "cmsPosts/record": { type } }),
      changes: [{ collection: "cmsPosts", id: "record", sourceVersion: 1 }] }))
      .rejects.toMatchObject({ message, status: 409, code: "library_publication_unavailable" });
  });
  it("permits Posts, Pages, Home, settings and media", async () => {
    await expect(guards.assertRequestedLibraryPublicationAvailable({ firestore,
      transaction: transactionFor({ "cmsPosts/story": { type: "post" } }),
      changes: [{ collection: "cmsPosts", id: "story", sourceVersion: 1 },
        { collection: "cmsPages", id: "home", sourceVersion: 1 }] })).resolves.toBeUndefined();
    for (const [collection, type] of [["cmsPosts", "post"], ["cmsPages", "page"], ["cmsPages", "home"],
      ["cmsSettings", "public-site-chrome"], ["media_assets", "image"]]) {
      await expect(guards.readFrozenLibraryPublicationMessage({ firestore, transaction: transactionFor({}),
        collection, documentId: "record", document: { type } })).resolves.toBeNull();
    }
  });
});
