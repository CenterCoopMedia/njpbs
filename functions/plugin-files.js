"use strict";
// cmsPluginFile: one file of an installed plugin's active build, for the CMS API Worker only
// (docs/cms/plugins.md, "Sealed staff screens"). The Worker adds the sealing headers. The files are
// reviewed code with no staff data, so the off switch and the active digest are the only checks.
// In plugin-embed-v1 mode it answers for the public embed address ("Framed embeds"), with its own checks. That
// read is here because this Function has the memory for a build, apart from the one that serves public pages.
const { gunzipSync } = require("node:zlib");
const { db } = require("./lib/firebase");
const { errorLogFields } = require("./lib/error-log-fields");
const { cmsOnRequest } = require("./lib/cms-edge");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { MAX_PLUGIN_UNPACKED_BYTES, readPluginTar } = require("./lib/plugin-archive");
const { readPluginEmbed } = require("./lib/plugin-embed-reader");
const { defaultArchiveStore, readArchive } = require("./lib/plugin-intake");
const { PLUGINS, PLUGIN_VERSIONS } = require("./lib/plugin-connections");

// One unpacked archive is at most 25 MiB, so an instance keeps the last few it served.
const KEPT_ARCHIVES = 3;

function createPluginFileHandler({ firestore = db, store = defaultArchiveStore() } = {}) {
  const archives = new Map();
  // A screen asks for its files at the same time, so they share one read of the archive.
  function unpack(pluginId, digest) {
    const files =
      archives.get(digest) ??
      readArchive(store, pluginId, digest).then((bytes) =>
        readPluginTar(gunzipSync(bytes, { maxOutputLength: 2 * MAX_PLUGIN_UNPACKED_BYTES })),
      );
    archives.delete(digest);
    archives.set(digest, files);
    if (archives.size > KEPT_ARCHIVES) archives.delete(archives.keys().next().value);
    files.catch(() => {
      if (archives.get(digest) === files) archives.delete(digest);
    });
    return files;
  }
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
    try {
      validateBoundedJsonRequest(req, 2 * 1024);
      if (req.body?.mode === "plugin-embed-v1")
        return res.status(200).json(await readPluginEmbed({ firestore, unpack, request: req.body.request }));
      const { plugin: id, digest, path } = req.body ?? {};
      const missing = () => res.status(404).json({ error: "This plugin file is not available." });
      if (
        typeof id !== "string" ||
        !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(id) ||
        typeof digest !== "string" ||
        !/^[a-f0-9]{64}$/.test(digest) ||
        typeof path !== "string"
      )
        return missing();
      const plugin = (await firestore.doc(`${PLUGINS}/${id}`).get()).data();
      if (!plugin?.enabled) return missing();
      const version = (await firestore.doc(`${PLUGIN_VERSIONS}/${plugin.activeVersionId}`).get()).data();
      if (version?.build?.digest !== digest) return missing();
      const bytes = (await unpack(id, digest)).get(path);
      if (!bytes) return missing();
      res.set("Content-Type", "application/octet-stream");
      return res.status(200).send(Buffer.from(bytes));
    } catch (error) {
      const status = Number.isInteger(error.status) && error.status < 500 ? error.status : 503;
      if (status >= 500) console.error("Plugin file read failed", errorLogFields(error));
      return res.status(status).json({ error: "This plugin file is not available." });
    }
  };
}

module.exports = {
  createPluginFileHandler,
  cmsPluginFile: cmsOnRequest({ invoker: "public", memory: "512MiB" }, createPluginFileHandler()),
};
