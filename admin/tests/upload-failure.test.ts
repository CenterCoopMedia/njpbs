import { afterEach, describe, expect, it, vi } from "vitest";
import { CONNECTION_FAILED_MESSAGE, HttpError, RequestNotDispatchedError } from "../src/lib/functions";
import { uploadThroughOutages } from "../src/lib/media-upload";
import { uploadFailureMessage, uploadNeedsChanges } from "../src/lib/upload-failure";
import { waitsForConnection } from "../src/lib/upload-wait";

const lost = () => new TypeError(CONNECTION_FAILED_MESSAGE);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("upload failure text", () => {
  it.each([
    ["the browser", new TypeError("Failed to fetch"), "Plain words."],
    ["a parser", new SyntaxError("Unexpected token < in JSON"), "Plain words."],
    ["the browser's request layer", new DOMException("signal is aborted", "InvalidStateError"), "Plain words."],
    [
      "the sign-in library",
      Object.assign(new Error("Firebase: Error (auth/network-request-failed)."), {
        name: "FirebaseError",
        code: "auth/network-request-failed",
      }),
      CONNECTION_FAILED_MESSAGE,
    ],
    ["a request that never left", new RequestNotDispatchedError(new TypeError("Load failed")), "Plain words."],
    ["something that is not an error", "boom", "Plain words."],
  ])("never shows the words of %s", (_source, error, shown) => {
    expect(uploadFailureMessage(error, "Plain words.")).toBe(shown);
  });

  it("keeps the server's answer and Boardwalk's own messages", () => {
    expect(uploadFailureMessage(new HttpError(413, "This file is too large."), "Plain words.")).toBe("This file is too large.");
    expect(uploadFailureMessage(new Error("The upload took too long. Try again."), "Plain words.")).toBe(
      "The upload took too long. Try again.",
    );
  });

  it("asks for changes only when the server refused the file", () => {
    expect(uploadNeedsChanges(new HttpError(400, "x"))).toBe(true);
    expect(uploadNeedsChanges(new HttpError(409, "x", { retryable: true }))).toBe(false);
    expect(uploadNeedsChanges(new HttpError(500, "x"))).toBe(false);
    expect(uploadNeedsChanges(lost())).toBe(false);
  });
});

describe("an upload through an outage", () => {
  it("sends again after a server that stopped, and gives up on the file after two more tries", async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockRejectedValueOnce(new HttpError(500, "Stopped")).mockResolvedValueOnce("uploaded");
    const waits: string[] = [];
    const first = uploadThroughOutages(send, new AbortController().signal, (message) => waits.push(message));
    await vi.runAllTimersAsync();
    await expect(first).resolves.toBe("uploaded");
    expect(waits).toEqual(["The upload was interrupted. Trying again."]);

    const down = vi.fn().mockRejectedValue(new HttpError(500, "Stopped"));
    const second = expect(uploadThroughOutages(down, new AbortController().signal)).rejects.toThrow("Stopped");
    await vi.runAllTimersAsync();
    await second;
    expect(down).toHaveBeenCalledTimes(3);
  });

  it("keeps trying for two minutes when the connection fails and the browser reports that it is online", async () => {
    vi.useFakeTimers();
    const started = Date.now();
    const back = started + 110_000;
    const send = vi.fn(async () => {
      if (Date.now() < back) throw lost();
      return "uploaded";
    });
    const waits: string[] = [];
    const result = uploadThroughOutages(send, new AbortController().signal, (message) => waits.push(message));
    await vi.runAllTimersAsync();
    await expect(result).resolves.toBe("uploaded");
    expect(waits.every(waitsForConnection)).toBe(true);
    // Staff wait at most 15 seconds after the connection returns.
    expect(Date.now() - back).toBeLessThanOrEqual(15_000);

    const down = vi.fn().mockRejectedValue(lost());
    const gaveUp = expect(uploadThroughOutages(down, new AbortController().signal)).rejects.toThrow(CONNECTION_FAILED_MESSAGE);
    const from = Date.now();
    await vi.runAllTimersAsync();
    await gaveUp;
    expect(Date.now() - from).toBeGreaterThanOrEqual(110_000);
  });

  it("does not send again a file the server refused", async () => {
    const send = vi.fn().mockRejectedValue(new HttpError(413, "Too large"));
    await expect(uploadThroughOutages(send, new AbortController().signal)).rejects.toThrow("Too large");
    expect(send).toHaveBeenCalledOnce();
  });

  it("waits while the browser is offline and continues when it is back", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const send = vi.fn().mockRejectedValueOnce(lost()).mockResolvedValueOnce("uploaded");
    const result = uploadThroughOutages(send, new AbortController().signal);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(send).toHaveBeenCalledOnce();
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await expect(result).resolves.toBe("uploaded");
  });

  it("stops waiting for the connection when staff cancel", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const controller = new AbortController();
    const send = vi.fn().mockRejectedValue(lost());
    const result = uploadThroughOutages(send, controller.signal);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    controller.abort();
    await expect(result).rejects.toThrow("The upload was canceled.");
  });
});
