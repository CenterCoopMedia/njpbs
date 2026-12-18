// Functions test group: unit
import { createRequire } from "node:module";
import { expect, it } from "vitest";

const { errorLogFields } = createRequire(import.meta.url)("../../functions/lib/error-log-fields.js");

it("logs the name, code and message of a Firestore index error", () => {
  const error = Object.assign(
    new Error("9 FAILED_PRECONDITION: The query requires an index. You can create it here: https://console.firebase.google.com/v1/r/project/demo/firestore/indexes?create_composite=ClBwcm9qZWN0cy9kZW1v"),
    { code: 9 },
  );
  expect(errorLogFields(error)).toEqual({
    errorName: "Error",
    errorCode: 9,
    errorMessage: "9 FAILED_PRECONDITION: The query requires an index. You can create it here: https:[redacted]?[redacted]",
  });
});

it("keeps credentials of known and unknown shapes out of the message", () => {
  const secrets = ["Bearer abc.def", "token=hunter2", `ya29.${"a".repeat(40)}`, `bot123456:${"B".repeat(35)}`, "staff@example.org"];
  const fields = errorLogFields(new TypeError(`request failed: ${secrets.join(" ")}`, { cause: { code: "ECONNRESET" } }));
  expect(fields).toMatchObject({ errorName: "TypeError", errorCode: "ECONNRESET" });
  for (const secret of secrets) expect(fields.errorMessage).not.toContain(secret.split(/[ =:]/).at(-1));
});

it("keeps input that a parser quotes out of the message", () => {
  let error;
  try {
    JSON.parse('{"text": private transcript words}');
  } catch (caught) {
    error = caught;
  }
  const { errorMessage: message } = errorLogFields(error);
  expect(message).toMatch(/^Unexpected token \[redacted\].* is not valid JSON$/);
  expect(message).not.toMatch(/private|text/);
  let tokenShaped;
  try {
    JSON.parse("private token=x");
  } catch (caught) {
    tokenShaped = caught;
  }
  expect(errorLogFields(tokenShaped).errorMessage).toBe("Unexpected token [redacted] is not valid JSON");
});

it("accepts a thrown value that is not an Error", () => {
  expect(errorLogFields("text")).toEqual({ errorName: "string", errorCode: null, errorMessage: "" });
  expect(errorLogFields(undefined)).toEqual({ errorName: "undefined", errorCode: null, errorMessage: "" });
});
