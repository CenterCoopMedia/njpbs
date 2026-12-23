import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimitNotice } from "../src/components/RateLimitNotice";
import { postFunction } from "../src/lib/functions";
import { rateLimitPause, tooManyTries } from "../src/lib/rate-limit";
import { spoken } from "./helpers/announcement";

vi.mock("../src/lib/firebase", async (original) => ({
  ...(await original<typeof import("../src/lib/firebase")>()),
  getRequiredAppCheckToken: vi.fn(async () => "app-check"),
}));

const fetchMock = vi.fn<typeof fetch>();
const gatewayRefusal = (seconds: number) =>
  new Response(JSON.stringify({ error: "Too many requests. Try again later." }), {
    status: 429,
    headers: { "retry-after": String(seconds), "x-rate-limit-scope": "actor" },
  });
const advance = (milliseconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  rateLimitPause.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a gateway rate limit", () => {
  it.each([
    [1, "1 second"], [1.2, "2 seconds"], [120, "120 seconds"], [121, "3 minutes"], [900, "15 minutes"], [21_600, "6 hours"],
  ])("names a wait of %s seconds in words", (seconds, words) => {
    expect(tooManyTries(seconds)).toBe(`Too many tries. Try again in ${words}.`);
  });

  it.each([
    ["cmsListContent", {}],
    ["cmsGetContent", {}],
    ["cmsSaveContent", { collection: "cmsPosts", document: {} }],
    ["cmsSaveSettings", {}],
  ])("waits and sends %s again by itself, with a countdown", async (endpoint, body) => {
    fetchMock.mockResolvedValueOnce(gatewayRefusal(5)).mockResolvedValue(Response.json({ success: true }));
    const view = render(<RateLimitNotice />);
    const reply = postFunction(endpoint, "token", body);
    await advance(0);
    expect(view.container).toHaveTextContent("Too many tries. Try again in 5 seconds. Boardwalk will try again by itself.");
    const heard = spoken();
    await advance(2_000);
    expect(view.container.querySelector("[aria-hidden]")).toHaveTextContent("Try again in 3 seconds.");
    expect(spoken()).toBe(heard);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await advance(3_250);
    await expect(reply).resolves.toEqual({ success: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(view.container).toBeEmptyDOMElement();
  });

  it.each([
    ["cmsPublish", {}],
    ["cmsPublishSettings", {}],
    ["cmsTransitionContent", {}],
    ["cmsBulkArchiveContent", {}],
    ["cmsPurgeBinnedImage", {}],
    ["cmsSaveContent", { publish: true, liveBlogUpdate: true }],
  ])("counts down for %s and waits for a click", async (endpoint, body) => {
    fetchMock.mockImplementation(async () => gatewayRefusal(5));
    const view = render(<RateLimitNotice />);
    const refused = expect(postFunction(endpoint, "token", body)).rejects.toMatchObject({
      status: 429, message: "Too many tries. Try again in 5 seconds.",
    });
    await advance(0);
    await refused;
    expect(view.container).not.toHaveTextContent("by itself");
    await advance(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(view.container).toBeEmptyDOMElement();
  });

  it("stops after three more tries, and at once for a long wait", async () => {
    fetchMock.mockImplementation(async () => gatewayRefusal(1));
    const refused = expect(postFunction("cmsListContent", "token", {})).rejects.toMatchObject({ status: 429 });
    await advance(10_000);
    await refused;
    expect(fetchMock).toHaveBeenCalledTimes(4);

    fetchMock.mockClear().mockImplementation(async () => gatewayRefusal(31));
    await expect(postFunction("cmsListContent", "token", {})).rejects.toMatchObject({
      message: "Too many tries. Try again in 31 seconds.",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops waiting when the caller cancels", async () => {
    fetchMock.mockImplementation(async () => gatewayRefusal(5));
    const controller = new AbortController();
    const cancelled = expect(
      postFunction("cmsListContent", "token", {}, {}, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    await advance(1_000);
    controller.abort();
    await cancelled;
    await advance(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a Function's own 429 words and never sends that request again", async () => {
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ error: "The transcript queue is full" }), { status: 429, headers: { "retry-after": "5" } }));
    await expect(postFunction("cmsListContent", "token", {})).rejects.toMatchObject({
      message: "The transcript queue is full", data: { retryAfterSeconds: 5 },
    });
    await advance(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
