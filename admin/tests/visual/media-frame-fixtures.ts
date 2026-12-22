import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { mediaTranscriptFixture } from "../../src/dev/fixtures/media-transcript";

// Functions answers for the media-refinement-frame specimen. The media visual specs and every
// gallery run through routeGalleryFixtures share them, so each runner measures the same frame.
export type MediaFrameState = {
  originalState: "available" | "archived" | "restoring" | "restored";
  /** The Functions endpoints the frame called, in order. */
  requests: string[];
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `delay` holds back each Functions answer, as a slow network does. The video bytes are not held. */
export async function answerMediaFrame(page: Page, state: MediaFrameState = { originalState: "available", requests: [] }, delay = 0) {
  const preview = await readFile(fileURLToPath(new URL("./fixtures/media-frame-preview.mp4", import.meta.url)));
  await page.route("**/local-media-frame-preview.mp4*", route => {
    // A native video needs byte-range support to expose its real seekable range.
    // A200-only intercepted file reports [0,0] even after all bytes are buffered.
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), preview.length - 1) : preview.length - 1;
    if (start >= preview.length || start > end) return route.fulfill({ status: 416,
      headers: { "content-range": `bytes */${preview.length}` } });
    return route.fulfill({ status: range ? 206 : 200, contentType: "video/mp4",
      headers: { "accept-ranges": "bytes", "content-length": String(end - start + 1),
        ...(range ? { "content-range": `bytes ${start}-${end}/${preview.length}` } : {}) },
      body: preview.subarray(start, end + 1) });
  });
  await page.route(/\/cms[A-Z][A-Za-z]+(?:\?.*)?$/, async route => {
    await wait(delay);
    const endpoint = new URL(route.request().url()).pathname.split("/").at(-1)!;
    state.requests.push(endpoint);
    if (endpoint === "cmsSourceMediaOriginal") {
      if (route.request().postDataJSON()?.action === "restore") state.originalState = "restoring";
      return route.fulfill({ json: { success: true, original: { state: state.originalState,
        archiveTier: ["archived", "restoring"].includes(state.originalState) ? "DEEP_ARCHIVE_ACCESS" : null,
        checkedAt: "2026-08-20T19:00:00.000Z" } } });
    }
    const fixture = mediaTranscriptFixture();
    const transcript = { ...fixture.transcript, languageCode: "en-US", maxSpeakers: 10,
      segments: fixture.segments, nextCursor: fixture.nextCursor };
    if (endpoint === "cmsCreateSourceMediaRead") return route.fulfill({ json: { success: true,
      access: { url: `${new URL(route.request().url()).origin}/local-media-frame-preview.mp4`, expiresAt: "2026-08-20T20:00:00.000Z",
        fileVersion: new URL(route.request().frame().url()).searchParams.has("replacement")
          ? "synthetic-replacement-version" : "synthetic-media-frame-version" } } });
    if (endpoint === "cmsGetMediaReview") return route.fulfill({ json: { success: true, review: null } });
    if (endpoint === "cmsListMediaComments") return route.fulfill({ json: { success: true, comments: [], nextCursor: null } });
    if (endpoint === "cmsListVideoClips") return route.fulfill({ json: { success: true, clips: [], nextCursor: null } });
    if (endpoint === "cmsGetVideoTranscript") return route.fulfill({ json: { success: true, cached: true, transcript } });
    if (endpoint === "cmsListVideoTranscripts") return route.fulfill({ json: { success: true, transcripts: [transcript], nextCursor: null } });
    if (endpoint === "cmsGetTranscriptionOptions") {
      const budget = { reservedSubmissions: 0, reservedAudioSeconds: 0, consumedSubmissions: 0, consumedAudioSeconds: 0,
        remainingSubmissions: 0, remainingAudioSeconds: 0 };
      return route.fulfill({ json: { success: true, enabled: false, credentials: [],
        provider: { id: "elevenlabs", model: "scribe_v2", wordTimings: true, languageCodes: ["en-US"], maxSpeakers: { min: 1, max: 10 } },
        limits: { requester: { submissions: 0, audioSeconds: 0, outstanding: 0 }, global: { submissions: 0, audioSeconds: 0 } },
        budget: { day: "2026-08-20", requester: budget, global: budget } } });
    }
    return route.fulfill({ status: 501, json: { error: "This local media-frame fixture has no response for that request." } });
  });
}

/** Functions answers for the transcript-paid-button specimen: one failed free transcript, then a queued paid one. */
export async function answerPaidTranscript(page: Page, delay = 0) {
  const processing = { provider: "local-whisper", stage: "failed", requestedBy: "Sample editor", requestedAt: "2026-12-22T15:00:00.000Z",
    startedAt: null, updatedAt: null, completedAt: null, percentComplete: null, statusCode: null };
  const failed = { id: "7".repeat(64), state: "failed", languageCode: "en-US", maxSpeakers: 4, processing };
  const paid = { ...failed, id: "8".repeat(64), state: "queued", processing: { ...processing, provider: "amazon-transcribe", stage: "queued" } };
  const transcripts = [failed];
  await page.route(/\/cms(?:ListVideoTranscripts|GetTranscriptionOptions|RequestVideoTranscript)$/, async route => {
    await wait(delay);
    const endpoint = new URL(route.request().url()).pathname.split("/").at(-1)!;
    if (endpoint === "cmsRequestVideoTranscript") {
      transcripts.unshift(paid);
      return route.fulfill({ json: { success: true, cached: false, transcript: paid } });
    }
    if (endpoint === "cmsListVideoTranscripts") return route.fulfill({ json: { success: true, transcripts, nextCursor: null } });
    const budget = { reservedSubmissions: 0, reservedAudioSeconds: 0, consumedSubmissions: 0, consumedAudioSeconds: 0,
      remainingSubmissions: 5, remainingAudioSeconds: 14_400, outstanding: 0 };
    return route.fulfill({ json: { success: true, enabled: true, credentials: [],
      provider: { id: "elevenlabs", model: "scribe_v2", wordTimings: true, languageCodes: ["en-US"], maxSpeakers: { min: 2, max: 10 },
        maxInputBytes: 2e9, minDurationSeconds: 0.1, maxDurationSeconds: 7200 },
      limits: { requester: { submissions: 5, audioSeconds: 14_400, outstanding: 1 }, global: { submissions: 20, audioSeconds: 36_000 } },
      budget: { day: "2026-12-22", requester: budget, global: budget } } });
  });
}
