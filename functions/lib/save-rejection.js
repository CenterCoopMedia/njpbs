"use strict";

// What a refused caller sees. The precise reason (which capability was missing,
// whose record it is) goes to the server log instead: it describes other people's
// authority and the record's ownership, neither of which the refused client should
// learn from a 403 body.
const FORBIDDEN_MESSAGE = "You do not have permission to save this record.";

// A draft without a section cannot publish or be scheduled. Its editor sees what is missing.
const SECTION_REQUIRED_MESSAGE = "Choose a section before you publish or schedule this Story.";

// A rejection that carries the status the client should see. Thrown from inside the
// transaction so the read-dependent checks can refuse without a response object in
// scope, then mapped back to a response by the catch below. This rides the `err.status`
// convention the auth helpers already use.
class SaveRejection extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.name = "SaveRejection";
    this.status = status;
    this.details = details;
  }
}

module.exports = { FORBIDDEN_MESSAGE, SECTION_REQUIRED_MESSAGE, SaveRejection };
