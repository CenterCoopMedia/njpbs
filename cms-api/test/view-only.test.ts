import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ENDPOINTS, type EndpointPolicy } from "../src/config";
import { CONTENT_OPS_ENDPOINT } from "../src/content-ops-route";
import { createCmsApiHandler, validateStaffSiteAccess, type CmsApiEnv } from "../src/index";
import { viewOnlyBody, viewOnlyEndpoint } from "../src/view-only";

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

const bindings: CmsApiEnv = {
  ...env,
  PREVIEW_RENDERER: undefined,
  ALLOW_LOCAL_ORIGINS: "false",
  CMS_EDGE_ORIGIN_SECRET: "test-edge-secret",
};

function api(viewOnly: boolean) {
  const uid = crypto.randomUUID();
  const forwarded: { url: string; body: string; contentType: string | null }[] = [];
  const deps = {
    verifyToken: async () => ({ uid, ...(viewOnly ? { viewOnly: true as const } : {}) }),
    fetchOrigin: (async (input: RequestInfo | URL, init?: RequestInit) => {
      forwarded.push({
        url: String(input),
        body: init?.body ? new TextDecoder().decode(init.body as ArrayBuffer) : "",
        contentType: new Headers(init?.headers).get("content-type"),
      });
      return Response.json({ success: true });
    }) as typeof fetch,
  };
  const worker = createCmsApiHandler(deps);
  const send = async (endpoint: string, body: BodyInit, contentType = "application/json") => {
    const response = await worker.fetch(
      new Request(`https://api.example.org/${endpoint}`, {
        method: "POST",
        headers: { authorization: "Bearer token", "cf-connecting-ip": uid, "content-type": contentType },
        body,
      }),
      bindings,
    );
    return { status: response.status, reply: (await response.json()) as { code?: string } };
  };
  return { deps, forwarded, send };
}

const signedIn = Object.entries<EndpointPolicy>(ENDPOINTS)
  .filter(([, policy]) => !policy.auth)
  .map(([endpoint, policy]) => ({ endpoint, multipart: policy.contentType === "multipart" }));

// Every request that a view-only account may make, by endpoint. "any" means that every body is
// admitted. Before you add a line, read the handler: it must write nothing for a person, contact
// nobody and start no paid work.
const ADMITTED: Record<string, "any" | string[]> = {
  registerStaffProfile: "any",
  cmsGetContent: "any",
  cmsListContent: "any",
  cmsListRevisions: "any",
  cmsGetRevision: "any",
  cmsGetSettings: "any",
  cmsGetCoverageLabels: "any",
  cmsGetNewsroomBanner: "any",
  cmsListBylineAuthors: "any",
  cmsListAuthorPagePosts: "any",
  cmsPostTemplates: ["list", "get"],
  cmsStoryLists: ["list", "get", "story"],
  cmsSpotlightArchive: ["search", "titles"],
  cmsDatasets: ["list", "get", "figure", "refresh", "release", "releases"],
  cmsPlugins: ["list", "status", "icon", "screens", "embeds"],
  cmsListMedia: "any",
  cmsSearchMedia: "any",
  cmsListMediaSources: "any",
  cmsListSourceMedia: "any",
  cmsListMediaCategories: "any",
  cmsListMediaFavorites: "any",
  cmsListMediaCollections: "any",
  cmsListMediaCollectionItems: "any",
  cmsGetMediaReview: "any",
  cmsListMediaComments: "any",
  cmsCreateMediaDownload: "any",
  cmsCreateSourceMediaRead: "any",
  cmsSourceMediaOriginal: ["notices"],
  cmsGetSourceVideoReplacement: "any",
  cmsGetVoiceoverAudio: "any",
  cmsVoiceoverReview: ["get-media"],
  cmsGetVideoClip: "any",
  cmsCreateVideoClipRead: "any",
  cmsManageVideoSubclips: ["list", "open"],
  cmsGetVideoTranscript: "any",
  cmsListVideoTranscripts: "any",
  cmsGetVideoSearchCorpus: "any",
  // Admitted by its format, which has a test below.
  cmsCreateVideoTranscriptRead: [],
  cmsGetBoardwalkUsage: "any",
  cmsListBugReports: "any",
  cmsGetBugReport: "any",
  cmsGetBugReportEvidence: "any",
};

// Every word in the Functions source, so any action name that starts to pass fails the first test.
const functionSources = (
  import.meta as ImportMeta & { glob(path: string, options: object): Record<string, string> }
).glob("../../functions/{*,lib/*}.js", { query: "?raw", import: "default", eager: true });
const words = new Set(
  Object.values(functionSources).flatMap((source) =>
    [...source.matchAll(/[a-z][A-Za-z_-]{1,40}/g)].map(([word]) => word),
  ),
);

describe("view-only agent accounts", () => {
  it("admits exactly the listed endpoints and actions", () => {
    const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).buffer;
    expect(words.size).toBeGreaterThan(1_000);
    expect(words).toContain("retry");
    const admitted: Record<string, "any" | string[]> = {};
    for (const endpoint of [...Object.keys(ENDPOINTS), CONTENT_OPS_ENDPOINT]) {
      if (viewOnlyBody(endpoint, encode({ action: "no-such-action" }))) admitted[endpoint] = "any";
      else if (viewOnlyEndpoint(endpoint))
        admitted[endpoint] = [...words].filter((action) => viewOnlyBody(endpoint, encode({ action }))).sort();
    }
    expect(admitted).toEqual(
      Object.fromEntries(Object.entries(ADMITTED).map(([name, set]) => [name, set === "any" ? set : [...set].sort()])),
    );
  });

  it("refuses every other endpoint before the Function, and leaves people alone", async () => {
    const agent = api(true);
    const person = api(false);
    for (const { endpoint, multipart } of [...signedIn, { endpoint: CONTENT_OPS_ENDPOINT, multipart: false }]) {
      const type = multipart ? "multipart/form-data; boundary=x" : "application/json";
      const sent = agent.forwarded.length;
      const { status, reply } = await agent.send(endpoint, "{}", type);
      if (ADMITTED[endpoint] === "any") expect([endpoint, status]).toEqual([endpoint, 200]);
      else {
        expect([endpoint, status, reply.code]).toEqual([endpoint, 403, "view_only"]);
        expect(agent.forwarded.length).toBe(sent);
      }
      expect([endpoint, (await person.send(endpoint, "{}", type)).reply.code]).not.toEqual([endpoint, "view_only"]);
    }
  });

  it.each([
    ["a comment export", "cmsListMediaComments", { mediaId: "a", export: "all" }, 403],
    ["the alerts", "cmsListMediaComments", { alerts: true }, 200],
    ["a plain transcript", "cmsCreateVideoTranscriptRead", { format: "txt" }, 200],
    ["a built transcript file", "cmsCreateVideoTranscriptRead", { format: "srt" }, 403],
    ["an action in a list", "cmsPlugins", { action: ["list"] }, 403],
    ["an array body", "cmsGetContent", [{ action: "list" }], 403],
  ])("decides %s from its values", async (_name, endpoint, body, status) => {
    expect((await api(true).send(endpoint, JSON.stringify(body))).status).toBe(status);
  });

  it("forwards only what it checked", async () => {
    const agent = api(true);
    const twice = '{"action":"approve","action":"list"}';
    expect((await agent.send("cmsDatasets", twice, "application/json; charset=utf-7")).status).toBe(200);
    expect(agent.forwarded.at(-1)).toMatchObject({ body: '{"action":"list"}', contentType: "application/json" });
    expect((await agent.send("cmsDatasets", '{"action":"list","action":"approve"}')).status).toBe(403);
  });

  it("refuses the live production stream and still opens the staff site", async () => {
    const { deps } = api(true);
    const deviceId = crypto.randomUUID();
    const query = new URLSearchParams({
      deviceId,
      sessionId: crypto.randomUUID(),
      sessionGeneration: "1",
      mappingVersion: "1",
    });
    const response = await createCmsApiHandler(deps).fetch(
      new Request(`https://api.example.org/live-production/agent?${query}`, {
        headers: { authorization: "Bearer token", upgrade: "websocket" },
      }),
      { ...bindings, LIVE_PRODUCTION_STREAM_ENABLED: "true" },
    );
    expect(response.status).toBe(403);
    const read = async () => new Response(null, { status: 204 });
    expect(await validateStaffSiteAccess(bindings, "token", "ip", { ...deps, fetchOrigin: read as typeof fetch })).toBe(
      204,
    );
  });
});
