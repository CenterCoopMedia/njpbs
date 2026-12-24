// Functions test group: unit
import { describe, expect, it } from "vitest";
import background from "../../functions/lib/post-background-outputs.js";
import { declaredWithdrawals } from "../../functions/lib/listed-withdrawal.js";
import context from "../../functions/lib/public-context-revision.js";

const rendererSha = "a".repeat(40), receiptDigest = "b".repeat(64), now = 1_800_000_000_000;
const page = { revision: 3, paths: ["/about-us/", "/about/"] };
const post = { revision: 4, postId: "withdrawn-a", slugs: ["withdrawn-story"] };
// The dev probe of Dec. 4, 2026: a listed Page unpublish, then a Post unpublish.
const live = (withdrawalRevision: number, recentWithdrawals: object[]) => ({ digest: "c".repeat(64), rendererSha,
  withdrawalRevision, postWithdrawalRevision: 1, pageWithdrawalRevision: 1, firstPageWithdrawalRevision: 3,
  latestPostWithdrawal: { count: 1, revision: 4 }, recentWithdrawals });
const verified = (output: string) => ({ owner: "post-background-v1", schemaVersion: 1, output, contextOnly: true,
  status: "verified", revision: 1, contextDigest: receiptDigest, after: background.dependency(null),
  receipt: { revision: 1, contextDigest: receiptDigest, rendererSha, verifiedAt: now - 60_000, manifest: [],
    withdrawalRevision: 2, postWithdrawalRevision: 0, recordWithdrawalRevision: 0, pageWithdrawalRevision: 0 } });

describe("the addresses of each withdrawal since a verified aggregate", () => {
  it("names a listed Page to the sitemap, and leaves it out of outputs that carry no Page", () => {
    expect(declaredWithdrawals(live(4, [page, post]), { withdrawalRevision: 2 }, "sitemap"))
      .toEqual({ revision: 4, posts: [{ postId: "withdrawn-a", slugs: ["withdrawn-story"] }], pages: page.paths });
    for (const output of ["listings", "feed", "contentApi", "programs"]) {
      expect(declaredWithdrawals(live(4, [page, post]), { withdrawalRevision: 2 }, output)?.pages).toEqual([]);
    }
  });

  it.each(["home", "search", "an-output-added-later"])("declares nothing to %s, which can hold an item's text under another address", output => {
    expect(declaredWithdrawals(live(4, [page, post]), { withdrawalRevision: 2 }, output)).toBeNull();
  });

  it("names a Program or an Event to each output that lists it, and declares nothing to the others or to an older Worker", () => {
    const record = { revision: 3, recordPaths: ["/programs/withdrawn/", "/shows/withdrawn/"] };
    for (const output of ["feed", "contentApi", "sitemap", "programs", "events"]) {
      expect(declaredWithdrawals(live(4, [record, post]), { withdrawalRevision: 2 }, output, { recordReaderSha: rendererSha }))
        .toEqual({ revision: 4, posts: [{ postId: "withdrawn-a", slugs: ["withdrawn-story"] }], pages: record.recordPaths });
    }
    expect(declaredWithdrawals(live(4, [record, post]), { withdrawalRevision: 2 }, "sitemap")).toBeNull();
    for (const output of ["videoCatalog", "home", "search"]) {
      expect(declaredWithdrawals(live(4, [record, post]), { withdrawalRevision: 2 }, output, { recordReaderSha: rendererSha })).toBeNull();
    }
  });

  it("says that nothing must be removed from the lists of Posts, which only link to a Program or an Event", () => {
    const record = { revision: 3, recordPaths: ["/programs/withdrawn/", "/shows/withdrawn/"] };
    const declared = (output: string, entries: object[], reader?: object) =>
      declaredWithdrawals(live(2 + entries.length, entries), { withdrawalRevision: 2 }, output, reader);
    for (const output of ["listings", "authors"]) {
      expect(declared(output, [record], { recordReaderSha: rendererSha })).toEqual({ revision: 3, posts: [], pages: [] });
      // A Post that was withdrawn too is still named.
      expect(declared(output, [record, post], { recordReaderSha: rendererSha })?.posts).toEqual([{ postId: "withdrawn-a", slugs: ["withdrawn-story"] }]);
      expect(declared(output, [record])).toBeNull();
    }
  });

  it("declares a Program to search only for an index from the release of the Worker that reads it", () => {
    const record = { revision: 3, recordPaths: ["/programs/withdrawn/"] }, next = "d".repeat(40);
    const search = (indexSha: string, workerSha?: string) =>
      declaredWithdrawals(live(3, [record]), { withdrawalRevision: 2, rendererSha: indexSha }, "meaningSearch", { recordReaderSha: workerSha });
    expect(search(next, next)?.pages).toEqual(record.recordPaths);
    // The new Worker can read the index of the release before it, which holds the text of the cards.
    expect(search(rendererSha, next)).toBeNull();
    expect(search(rendererSha)).toBeNull();
  });

  it("names the outside address of a withdrawn custom-link Page to each output, and only to a Worker that removes its links", () => {
    const custom = { revision: 3, linkPaths: ["/partner/"], links: ["https://example.org/story"] };
    const declared = (output: string, reader?: object) =>
      declaredWithdrawals(live(4, [custom, post]), { withdrawalRevision: 2 }, output, reader);
    const posts = [{ postId: "withdrawn-a", slugs: ["withdrawn-story"] }];
    for (const output of ["listings", "authors", "feed", "contentApi", "programs", "events", "videoCatalog"])
      expect(declared(output, { removesLinks: true })).toEqual({ revision: 4, posts, pages: [], links: custom.links });
    for (const output of ["sitemap", "meaningSearch"])
      expect(declared(output, { removesLinks: true })).toEqual({ revision: 4, posts, pages: custom.linkPaths, links: custom.links });
    for (const output of ["listings", "feed", "sitemap", "meaningSearch"]) {
      expect(declared(output)).toBeNull();
      expect(declared(output, { recordReaderSha: rendererSha })).toBeNull();
    }
    expect(declared("home", { removesLinks: true })).toBeNull();
  });

  it("refuses to declare when any withdrawal since the receipt has no recorded addresses", () => {
    expect(declaredWithdrawals(live(4, [post]), { withdrawalRevision: 2 }, "listings")).toBeNull();
    expect(declaredWithdrawals(live(4, [page, post]), { withdrawalRevision: 4 }, "listings")).toBeNull();
    expect(declaredWithdrawals({ ...live(4, [page, post]), recentWithdrawals: undefined }, { withdrawalRevision: 3 }, "sitemap")).toBeNull();
  });

  it.each(["sitemap", "programs", "listings"])("serves the %s output that predates both unpublishes with their addresses", output => {
    const health = background.backgroundHealth(verified(output), background.dependency(null), live(4, [page, post]), now);
    expect([health.withdrawalBlocked, health.servingBlocked]).toEqual([false, false]);
    expect(health.withdrawn?.revision).toBe(4);
    const state = background.selectServingState(verified(output), background.dependency(null), live(4, [page, post]), now);
    expect(state.withdrawn).toEqual(health.withdrawn);
  });

  it("keeps the regeneration fence for a withdrawal recorded without addresses", () => {
    const health = background.backgroundHealth(verified("sitemap"), background.dependency(null), live(4, [post]), now);
    expect([health.withdrawalBlocked, health.withdrawn]).toEqual([true, null]);
    expect(() => background.selectServingState(verified("sitemap"), background.dependency(null), live(4, [post]), now))
      .toThrow(expect.objectContaining({ code: "background-withdrawal-unverified" }));
  });
});

describe("recording a withdrawal's addresses with its revision", () => {
  const bump = (state: object, options: object) => {
    let written: Record<string, unknown> = {};
    const transaction = { set: (_ref: unknown, value: Record<string, unknown>) => { written = value; } };
    context.bumpPublicContextRevision(transaction, { doc: (path: string) => path }, { withdrawal: true, ...options, postWithdrawal: state });
    return written.recentWithdrawals;
  };

  it("appends the next revision and keeps only the latest twenty", () => {
    const older = Array.from({ length: 20 }, (_, index) => ({ revision: index + 1, paths: [`/page-${index + 1}/`] }));
    const recent = bump({ withdrawalRevision: 20, recentWithdrawals: older }, { withdrawnAddresses: { postId: "p", slugs: ["s"] } }) as object[];
    expect(recent).toHaveLength(20);
    expect(recent[0]).toEqual({ revision: 2, paths: ["/page-2/"] });
    expect(recent.at(-1)).toEqual({ revision: 21, postId: "p", slugs: ["s"] });
  });

  it("records nothing for a withdrawal without addresses, so outputs that predate it stay fenced", () => {
    expect(bump({ withdrawalRevision: 3, recentWithdrawals: [page] }, {})).toBeUndefined();
  });
});
