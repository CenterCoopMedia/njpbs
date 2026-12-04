"use strict";
const p = require("./public-release-pair");
// Stored roots may contain validated operational metadata; wire selectors stay strict.
const parseStoredSelector = p.parseStoredPublicReleaseSelector;
module.exports = { parseStoredSelector };
