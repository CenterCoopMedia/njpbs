"use strict";

// Functions names for the page registry in packages/content-core/src/public-pages.ts,
// which `npm run functions:build` compiles to ./public-pages.js. Callers here use
// null for "no page" and the template and section names below.
const {
  PUBLIC_PAGES,
  isAvailablePageSlug,
  isCustomPageId: isCustomPageIdString,
  publicPagePath: pagePath,
} = require("./public-pages");

const byPage = (value) => Object.freeze(Object.fromEntries(PUBLIC_PAGES.map((page) => [page.id, value(page)])));
const PAGE_EDITOR_TEMPLATES = byPage((page) => page.editorTemplate);
const PAGE_SECTIONS = byPage((page) => page.area);
const PUBLIC_PAGE_DEFINITIONS = byPage(({ path, family, aliases }) =>
  Object.freeze(aliases ? { path, family, aliases: Object.freeze([...aliases]) } : { path, family }),
);

const isCustomPageId = (pageId) => typeof pageId === "string" && isCustomPageIdString(pageId);
const editorTemplateForPage = (pageId) =>
  Object.hasOwn(PAGE_EDITOR_TEMPLATES, pageId)
    ? PAGE_EDITOR_TEMPLATES[pageId]
    : isCustomPageId(pageId)
      ? "genericPage"
      : null;
const contentSectionForPage = (pageId) => (Object.hasOwn(PAGE_SECTIONS, pageId) ? PAGE_SECTIONS[pageId] : null);

function publicPageDefinition(pageId) {
  if (Object.hasOwn(PUBLIC_PAGE_DEFINITIONS, pageId)) {
    return {
      id: pageId,
      template: PAGE_EDITOR_TEMPLATES[pageId],
      section: PAGE_SECTIONS[pageId],
      ...PUBLIC_PAGE_DEFINITIONS[pageId],
    };
  }
  return isCustomPageId(pageId)
    ? { id: pageId, template: "genericPage", section: null, path: `/${pageId}/`, family: "article" }
    : null;
}

const publicPagePath = (pageId, metadata) => (typeof pageId === "string" ? (pagePath(pageId, metadata) ?? null) : null);

module.exports = {
  isCustomPageId,
  isAvailablePageSlug,
  publicPagePath,
  PAGE_EDITOR_TEMPLATES,
  PAGE_SECTIONS,
  PUBLIC_PAGE_DEFINITIONS,
  editorTemplateForPage,
  contentSectionForPage,
  publicPageDefinition,
};
