import { describe, expect, it } from "vitest";
import { withoutEndedSections } from "../workers/src/ended-sections";
import { HIDE_SECTION_SCRIPT } from "../packages/content-core/src/section-hide";

const END = "2027-01-01T04:59:00.000Z";
const end = Date.parse(END);
const page = (hideAfter = END) =>
  `<html><head><title>Schedule</title></head><body><h1>Schedule</h1><hr><div data-block-id="n" data-hide-after="${hideAfter}" data-schedule-pending><p>Tonight</p><script>${HIDE_SECTION_SCRIPT}</script></div><p>After</p></body></html>`;
const reply = (body: BodyInit | null, headers: Record<string, string> = {}, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", ...headers } });

describe("a page that was built or kept before the hide time", () => {
  it("leaves the worker without the passed section, its text or its script", async () => {
    const html = await withoutEndedSections(reply(page(), { "x-njpbs-content-source": "r2-last-good" }), end).text();
    expect(html).toBe(
      "<html><head><title>Schedule</title></head><body><h1>Schedule</h1><hr><p>After</p></body></html>",
    );
  });
  it("keeps the section until the time, byte for byte", async () => {
    expect(await withoutEndedSections(reply(page()), end - 1).text()).toBe(page());
  });
  it("keeps a section whose time it cannot read", async () => {
    expect(await withoutEndedSections(reply(page("soon")), end).text()).toBe(page("soon"));
  });
  it("does not touch exact-byte replies, other types, redirects or empty bodies", () => {
    for (const response of [
      reply(page(), { "x-njpbs-html-sha256": "a".repeat(64) }),
      reply(page(), { "content-type": "application/json" }),
      reply(null, { location: "/schedule/" }, 301),
      reply(null, {}, 304),
      reply(null),
    ])
      expect(withoutEndedSections(response, end)).toBe(response);
  });
});
