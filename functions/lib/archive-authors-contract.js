// Generated from packages/content-core/src/archive-authors.ts.
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// contract:packages/content-core/src/archive-authors.ts
var archive_authors_exports = {};
__export(archive_authors_exports, {
  archiveAuthorSlug: () => archiveAuthorSlug
});
module.exports = __toCommonJS(archive_authors_exports);
var ORGANIZATIONS = /* @__PURE__ */ new Set([
  "America Public Media",
  "Associated Press",
  "Grist reporters",
  "Grist staff",
  "National Public Radio",
  "New Jersey Arts News Staff",
  "New Jersey State House News Service",
  "New Jersey Urban Mayors Association",
  "Newsworks",
  "NJ ArtsNews",
  "NJ Communities United",
  "NJ Spotlight News",
  "NJ Staff",
  "NJ Utility Scale Solar Association",
  "NJPR",
  "NJTV News",
  "NorthJersey.com",
  "NPR National Public Radio",
  "Partners",
  "philly.com",
  "PolitiFact",
  "Pro Publica, NPR",
  "PSE&G",
  "Route 40",
  "Rutgers Today",
  "School Meals for All New Jersey Coalition",
  "South Jersey Climate News",
  "WBGO News",
  "WHYY News",
  "WNYC"
]);
var slug = (name) => name.normalize("NFKD").replace(/[\p{M}’'.]/gu, "").toLowerCase().replace(/ø/g, "o").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
var archiveAuthorSlug = (name) => ORGANIZATIONS.has(name) ? null : slug(name) || null;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  archiveAuthorSlug
});
