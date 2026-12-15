// Decides whether firestore.indexes.json serves a Firestore query, using the
// production index rules. The emulator runs any query without an index, so
// a missing index otherwise first shows up as FAILED_PRECONDITION in
// production (the plugin status 500 from #1291). Delete this module and its
// test setup when the emulator enforces indexes (firebase-tools #2027).

/** Where the test setup keeps the SDK's own toProto. */
export const ORIGINAL_TO_PROTO = Symbol.for("njpbs.firestoreIndexEnforcement.toProto");

const EQUALITY = new Set(["EQUAL", "IN", "ARRAY_CONTAINS", "ARRAY_CONTAINS_ANY", "IS_NULL", "IS_NAN"]);
const CONTAINS = new Set(["ARRAY_CONTAINS", "ARRAY_CONTAINS_ANY"]);
const INEQUALITY = new Set([
  "LESS_THAN", "LESS_THAN_OR_EQUAL", "GREATER_THAN", "GREATER_THAN_OR_EQUAL",
  "NOT_EQUAL", "NOT_IN", "IS_NOT_NULL", "IS_NOT_NAN",
]);
const NAME = "__name__";

// Proto field paths quote segments with backticks; the index file does not.
const plainPath = (path) => path.replace(/`/g, "");

/** Splits a StructuredQuery `where` proto into AND groups (disjunctive normal form). */
export function disjuncts(where) {
  if (!where) return [[]];
  if (where.fieldFilter) {
    return [[{ field: plainPath(where.fieldFilter.field.fieldPath), op: where.fieldFilter.op }]];
  }
  if (where.unaryFilter) {
    return [[{ field: plainPath(where.unaryFilter.field.fieldPath), op: where.unaryFilter.op }]];
  }
  const parts = where.compositeFilter.filters.map(disjuncts);
  if (where.compositeFilter.op === "OR") return parts.flat();
  return parts.reduce((left, right) => left.flatMap((a) => right.map((b) => [...a, ...b])), [[]]);
}

/**
 * The order the backend applies: explicit orders, then unordered inequality
 * fields in name order, then the document name, in the last explicit
 * direction (the same rule as the Admin SDK's createImplicitOrderBy).
 */
export function effectiveOrders(explicit, filters) {
  const orders = explicit.map(({ field, direction }) => ({ field: plainPath(field), direction }));
  const seen = new Set(orders.map((order) => order.field));
  const direction = orders.at(-1)?.direction ?? "ASCENDING";
  const inequalities = [...new Set(filters.filter((f) => INEQUALITY.has(f.op)).map((f) => f.field))].sort();
  for (const field of inequalities) {
    if (field !== NAME && !seen.has(field)) orders.push({ field, direction }), seen.add(field);
  }
  if (!seen.has(NAME)) orders.push({ field: NAME, direction });
  return orders;
}

const sameOrders = (a, b) =>
  a.length === b.length && a.every((order, i) => order.field === b[i].field && order.direction === b[i].direction);

/** Index fields with the implicit trailing document name made explicit. */
function indexFields(index) {
  const fields = index.fields.map((f) => ({ field: f.fieldPath, direction: f.order, arrayConfig: f.arrayConfig }));
  const last = fields.at(-1);
  if (last.field !== NAME) fields.push({ field: NAME, direction: last.direction ?? "ASCENDING" });
  return fields;
}

function singleFieldServed(config, collection, scope, field, mode) {
  const override = config.fieldOverrides?.find((o) => o.collectionGroup === collection && o.fieldPath === field);
  // Without an override, every field has collection-scope ascending,
  // descending and array-contains indexes and no collection-group index.
  if (!override) return scope === "COLLECTION";
  return override.indexes.some((i) => i.queryScope === scope && (i.order ?? i.arrayConfig) === mode);
}

// Composite indexes serve a group when each ends with exactly its sort and
// their equality prefixes together cover every equality field.
function compositeServes(config, collection, scope, equality, sort) {
  const covered = new Set();
  let usableIndex = false;
  for (const index of config.indexes) {
    if (index.collectionGroup !== collection || index.queryScope !== scope) continue;
    const fields = indexFields(index);
    const prefix = fields.slice(0, fields.length - sort.length);
    if (!sameOrders(fields.slice(prefix.length), sort)) continue;
    const usable = prefix.every((f) => {
      const mode = equality.get(f.field);
      return mode !== undefined && (f.arrayConfig === "CONTAINS") === (mode === "CONTAINS");
    });
    if (usable) prefix.forEach((f) => covered.add(f.field)), (usableIndex = true);
  }
  return usableIndex && [...equality.keys()].every((field) => covered.has(field));
}

/** The index one AND group needs, or null when the configured indexes serve it. */
function missingForGroup(config, { collection, scope, filters, orders }) {
  const equality = new Map();
  for (const { field, op } of filters) {
    if (field !== NAME && EQUALITY.has(op)) equality.set(field, CONTAINS.has(op) ? "CONTAINS" : "ASCENDING");
  }
  // An order on a field fixed by == changes nothing, so the backend drops it.
  const fixed = new Set(
    filters.filter((f) => f.field !== NAME && (f.op === "EQUAL" || f.op === "IS_NULL")).map((f) => f.field),
  );
  const sort = orders.filter((order) => !fixed.has(order.field));
  const sortFields = sort.slice(0, -1);
  const nameDirection = sort.at(-1).direction;

  if (sortFields.length === 0) {
    // Equality filters only: the backend merges single-field indexes.
    if ([...equality].every(([field, mode]) => singleFieldServed(config, collection, scope, field, mode))) return null;
  } else if (equality.size === 0 && sortFields.length === 1 && sortFields[0].direction === nameDirection) {
    if (singleFieldServed(config, collection, scope, sortFields[0].field, sortFields[0].direction)) return null;
  }
  if (compositeServes(config, collection, scope, equality, sort)) return null;

  const fields = [...equality].sort(([a], [b]) => a.localeCompare(b))
    .map(([fieldPath, mode]) => (mode === "CONTAINS" ? { fieldPath, arrayConfig: "CONTAINS" } : { fieldPath, order: "ASCENDING" }));
  fields.push(...sortFields.map(({ field, direction }) => ({ fieldPath: field, order: direction })));
  const lastDirection = fields.at(-1)?.order ?? "ASCENDING";
  if (sortFields.length && nameDirection !== lastDirection) fields.push({ fieldPath: NAME, order: nameDirection });
  return { collectionGroup: collection, queryScope: scope, fields };
}

/**
 * Returns the indexes a StructuredQuery proto needs and the configuration
 * lacks (empty when it is served). Field-only indexes are reported in the
 * composite shape; add them to fieldOverrides when they have one field.
 */
export function missingIndexes(structuredQuery, config) {
  const from = structuredQuery.from?.[0];
  if (!from?.collectionId) return [];
  const collection = from.collectionId;
  const scope = from.allDescendants ? "COLLECTION_GROUP" : "COLLECTION";
  const found = new Map();
  for (const filters of disjuncts(structuredQuery.where)) {
    const orders = effectiveOrders(structuredQuery.orderBy?.map((o) => ({ field: o.field.fieldPath, direction: o.direction })) ?? [], filters);
    const missing = missingForGroup(config, { collection, scope, filters, orders });
    if (missing) found.set(JSON.stringify(missing), missing);
  }
  return [...found.values()];
}
