"use strict";

const noop = () => {};
async function preparePublicReleaseProducerInTransaction() { return noop; }
function publicReleaseProducerOperation() { return null; }
function publicContentChange() { return null; }

module.exports = { preparePublicReleaseProducerInTransaction, publicReleaseProducerOperation, publicContentChange };
