"use strict";

const editorPath = /^\/content\/(pages|post)\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})\/edit$/;

function previewSmokeFixture(target) {
  let editor;
  try {
    editor = JSON.parse(target)?.editor;
  } catch {
    return null;
  }
  const match = typeof editor === "string" && editorPath.exec(editor);
  if (!match) return null;
  return { collection: match[1] === "post" ? "cmsPosts" : "cmsPages", id: match[2] };
}

module.exports = { editorPath, previewSmokeFixture };
