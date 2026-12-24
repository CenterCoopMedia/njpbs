"use strict";

// A refusal that only means "not yet": the request is good, nothing changed, and it can be sent again as it is.
// Boardwalk waits and asks again on this code instead of showing a failure (admin/src/lib/wait-for-turn.ts, #2275).
const WAIT_FOR_TURN = Object.freeze({ code: "wait_for_turn" });

module.exports = { WAIT_FOR_TURN };
