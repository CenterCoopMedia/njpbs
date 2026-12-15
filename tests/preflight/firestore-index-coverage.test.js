import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { missingIndexes, ORIGINAL_TO_PROTO } from "../helpers/firestore-index-coverage.mjs";

const { Filter, Firestore, FieldPath } = createRequire(new URL("../../functions/package.json", import.meta.url))(
  "@google-cloud/firestore",
);
const db = new Firestore({ projectId: "demo-index-coverage" });
const repository = JSON.parse(readFileSync(new URL("../../firestore.indexes.json", import.meta.url), "utf8"));
const proto = (query) => query[ORIGINAL_TO_PROTO]().structuredQuery;
const index = (collectionGroup, ...fields) => ({
  collectionGroup,
  queryScope: "COLLECTION",
  fields: fields.map((spec) => {
    const [fieldPath, mode] = spec.split(" ");
    return mode === "CONTAINS" ? { fieldPath, arrayConfig: "CONTAINS" } : { fieldPath, order: mode ?? "ASCENDING" };
  }),
});
const needs = (query, indexes, fieldOverrides = []) => missingIndexes(proto(query), { indexes, fieldOverrides });

describe("Firestore index coverage", () => {
  const logs = db.collection("admin_logs");
  const pluginActivity = logs
    .where("actorUid", "==", "system:plugin:data-hub")
    .where("action", "==", "plugin.data.publish")
    .orderBy("timestamp")
    .limitToLast(6);

  it("needs a descending index for limitToLast, as production did for plugin activity", () => {
    const ascending = index("admin_logs", "actorUid", "action", "timestamp");
    expect(needs(pluginActivity, [ascending])).toEqual([index("admin_logs", "action", "actorUid", "timestamp DESCENDING")]);
    expect(needs(pluginActivity, [index("admin_logs", "actorUid", "action", "timestamp DESCENDING")])).toEqual([]);
  });

  it("serves the plugin activity query from the repository index file", () => {
    expect(missingIndexes(proto(pluginActivity), repository)).toEqual([]);
  });

  it("serves equality-only and single-order queries from single-field indexes", () => {
    expect(needs(logs.where("a", "==", 1).where("b", "in", [1, 2]).where("c", "array-contains", 3), [])).toEqual([]);
    expect(needs(logs.orderBy("at", "desc").limit(5), [])).toEqual([]);
    expect(needs(logs.where("at", ">", 1), [])).toEqual([]);
    expect(needs(logs.where("a", "==", 1).orderBy("a"), [])).toEqual([]);
    expect(needs(logs.where(FieldPath.documentId(), "in", ["x"]).where("a", "==", 1), [])).toEqual([]);
    expect(needs(logs.where(FieldPath.documentId(), "==", "x"), [])).toEqual([]);
  });

  it("refuses a single-field query on an exempted field and a collection group without an override", () => {
    const exempt = [{ collectionGroup: "admin_logs", fieldPath: "a", indexes: [] }];
    expect(needs(logs.where("a", "==", 1), [], exempt)).toHaveLength(1);
    const usage = db.collectionGroup("mediaUsage").where("state", "==", "active").where("assetIds", "array-contains", "a");
    const usageIndex = { ...index("mediaUsage", "state", "assetIds CONTAINS"), queryScope: "COLLECTION_GROUP" };
    expect(needs(usage, [usageIndex])).toEqual([]);
    expect(needs(usage, [])).toHaveLength(1);
    expect(needs(db.collectionGroup("admin_logs").orderBy("at"), [])).toEqual([
      { collectionGroup: "admin_logs", queryScope: "COLLECTION_GROUP", fields: [{ fieldPath: "at", order: "ASCENDING" }] },
    ]);
  });

  it("needs an equality prefix before a range or order, with array-contains as CONTAINS", () => {
    expect(needs(logs.where("a", "==", 1).where("at", ">", 2), [])).toEqual([index("admin_logs", "a", "at")]);
    expect(needs(logs.where("tags", "array-contains", "x").orderBy("at", "desc"), [index("admin_logs", "tags", "at DESCENDING")]))
      .toHaveLength(1);
    expect(needs(logs.where("tags", "array-contains", "x").orderBy("at", "desc"), [index("admin_logs", "tags CONTAINS", "at DESCENDING")]))
      .toEqual([]);
  });

  it("matches the document-name direction and merges indexes that share the sort", () => {
    const query = logs.where("a", "==", 1).where("b", "==", 2).orderBy("at", "desc");
    expect(needs(query, [index("admin_logs", "a", "at DESCENDING"), index("admin_logs", "b", "at DESCENDING")])).toEqual([]);
    expect(needs(query, [index("admin_logs", "a", "at DESCENDING")])).toHaveLength(1);
    expect(needs(logs.orderBy("at", "desc").orderBy(FieldPath.documentId()), [])).toEqual([
      index("admin_logs", "at DESCENDING", "__name__"),
    ]);
  });

  it("checks every branch of an OR query", () => {
    const query = logs.where(Filter.or(Filter.where("a", "==", 1), Filter.where("b", "==", 2))).orderBy("at");
    expect(needs(query, [index("admin_logs", "a", "at")])).toEqual([index("admin_logs", "b", "at")]);
  });
});
