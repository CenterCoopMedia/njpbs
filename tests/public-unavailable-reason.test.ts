import { expect, it } from "vitest";
import { attributeUnavailable, UNAVAILABLE_REASON_HEADER, withUnavailableReason } from "../workers/src/public-unavailable-reason";

const immutable = (status: number) => {
  const response = new Response("body", { status, headers: { "retry-after": "1" } });
  Object.defineProperty(response, "headers", { value: new Proxy(response.headers, { get(target, name) {
    if (name === "set") return () => { throw new TypeError("immutable headers"); };
    const value = Reflect.get(target, name);
    return typeof value === "function" ? value.bind(target) : value;
  } }) });
  return response;
};

it("names a 503 and leaves other statuses unchanged", async () => {
  const response = new Response(null, { status: 503, headers: { "retry-after": "1" } });
  expect(withUnavailableReason(response, "post-decision-pending")).toBe(response);
  expect(response.headers.get(UNAVAILABLE_REASON_HEADER)).toBe("post-decision-pending");
  expect(response.headers.get("retry-after")).toBe("1");
  const gone = new Response(null, { status: 410 });
  expect(withUnavailableReason(gone, "post-decision-pending")).toBe(gone);
  expect(gone.headers.has(UNAVAILABLE_REASON_HEADER)).toBe(false);
  const copied = withUnavailableReason(immutable(503), "post-assets-unavailable");
  expect([copied.status, copied.headers.get(UNAVAILABLE_REASON_HEADER), copied.headers.get("retry-after"), await copied.text()])
    .toEqual([503, "post-assets-unavailable", "1", "body"]);
});

it("attributes only an unnamed 503 at the shared exit", async () => {
  const named = withUnavailableReason(new Response(null, { status: 503 }), "post-decision-pending");
  expect(attributeUnavailable(named).headers.get(UNAVAILABLE_REASON_HEADER)).toBe("post-decision-pending");
  expect(attributeUnavailable(new Response(null, { status: 503 })).headers.get(UNAVAILABLE_REASON_HEADER)).toBe("unattributed");
  const ok = new Response("ok");
  expect(attributeUnavailable(ok)).toBe(ok);
  expect(ok.headers.has(UNAVAILABLE_REASON_HEADER)).toBe(false);
  const copied = attributeUnavailable(immutable(503));
  expect([copied.headers.get(UNAVAILABLE_REASON_HEADER), await copied.text()]).toEqual(["unattributed", "body"]);
  expect(attributeUnavailable(immutable(404)).headers.has(UNAVAILABLE_REASON_HEADER)).toBe(false);
});
