import { DEFAULT_PUBLIC_SITE_CHROME_SETTINGS } from "../../packages/content-core/src/cms-settings";
import { electricityProjection } from "../tests/fixtures/hub-electricity.ts";
import { defaultDataHubBlocks } from "../../packages/content-core/src/data-hub-composition.ts";
import { assertPublishedResources } from "../src/lib/published-resource-check";
import { createHomeNewsletterBlock } from "../../packages/content-core/src/home-newsletter-section";
import { escapeHtml, type PageBlock } from "../../packages/content-core/src/content-model";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile, cp } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import {
  publishedPageRead,
  retainedHomeSources,
  pageIds,
  fallbackPageRead,
  fallbackPageIds,
  now,
} from "../tests/fixtures/published-pages/fixtures";
import { projectPublishedPageRead } from "../src/lib/published-page-render";
import { projectPublicPageContextRead } from "../src/lib/public-page-context-render";
import { comparePostHtml } from "../src/lib/post-html-comparison";
import scheduleData from "../tests/fixtures/schedule-2026-11-15-pbs.json";
import { loadScheduleData } from "../src/lib/schedule-data";
import { buildScheduleExport } from "../src/lib/schedule-export";
import type { BakedScheduleData } from "../src/lib/schedule-feed";
import { refusedInlineScripts } from "./refused-inline-scripts";
import { checkNewslettersSignup } from "./check-newsletters-signup";
import { assertGivingPageOrder } from "../tests/fixtures/giving-page";
import {
  pageCompositionSeed,
  pageSeedAsset,
  pageSeedAssetIds,
} from "../../packages/content-core/src/page-composition-seeds";
import staffPage from "../../tests/fixtures/staff-page-editorial.json";

const require = createRequire(new URL("../../tests/public-post-runtime/package.json", import.meta.url));
const { Miniflare, Response: WorkerResponse } = require("miniflare");
const site = fileURLToPath(new URL("../", import.meta.url));
const repo = fileURLToPath(new URL("../../", import.meta.url));
const scheduleDataPath = fileURLToPath(
  new URL("../tests/fixtures/schedule-corrections-2026-10-source.json", import.meta.url),
);
const release = JSON.parse(
  await readFile(new URL("../.public-page-renderer/renderer-release.json", import.meta.url), "utf8"),
);
assert.equal(release.environment, "development");
const rendererSha: string = release.rendererSha;
execFileSync(
  process.execPath,
  [
    fileURLToPath(new URL("../node_modules/astro/bin/astro.mjs", import.meta.url)),
    "build",
    "--config",
    "astro.public-page-fixtures.config.mjs",
  ],
  {
    cwd: site,
    stdio: "inherit",
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      NODE_ENV: "production",
      CMS_CONTENT_MODE: "published",
      SCHEDULE_DATA_PATH: scheduleDataPath,
      CMS_DEPLOYMENT_ENVIRONMENT: "development",
      CMS_DEV_FROZEN_BUILD: "1",
      CMS_OFFLINE_BUILD: "1",
      PUBLIC_GA4_REQUIRED: "0",
      PUBLIC_REPORT_REQUIRED: "0",
      PUBLIC_SHARE_REQUIRED: "0",
      CMS_COMPILED_RENDERER_SHA: rendererSha,
      ASTRO_TELEMETRY_DISABLED: "1",
    },
  },
);
/** A section with a hide time, on a page of ordinary sections and on a service page (#2305). */
async function checkHideAfter(render: (content: unknown) => Promise<string>) {
  const hideAfter = "2026-10-13T03:59:00.000Z";
  const html = async (pageId: string, blocks: PageBlock[], at: Date) => {
    const read = publishedPageRead(pageId, rendererSha);
    read.page.blocks = blocks.map((block, order) => ({ ...block, order }));
    return render(await projectPublishedPageRead(read, pageId, rendererSha, at));
  };
  const prose = (id: string, extra: Partial<PageBlock> = {}) =>
    ({
      id,
      type: "prose",
      visible: true,
      data: {
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `Words of ${id}` }] }] },
      },
      ...extra,
    }) as PageBlock;
  const line = (id: string) => ({ id, type: "divider", visible: true, data: {} }) as PageBlock;
  const ended = new Date(hideAfter);
  for (const pageId of ["contact", "about"]) {
    const lead = pageId === "about" ? [pageCompositionSeed("about")!.blocks[0]!] : [];
    const timed = [...lead, prose("first"), line("line-1"), prose("notice", { hideAfter }), line("line-2"), prose("z")];
    const plain = [...lead, prose("first"), line("line-1"), prose("z")];
    const before = await html(pageId, timed, now);
    assert.match(before, /Words of notice/);
    assert.equal(
      (before.match(/data-hide-after="/g) ?? []).length,
      2,
      "The section and its spare divider have the time",
    );
    // After the time the page is the page that staff would have without the section.
    assert.equal(await html(pageId, timed, ended), await html(pageId, plain, ended), `${pageId} after the hide time`);
    const plainHtml = await html(pageId, plain, now);
    assert.doesNotMatch(plainHtml, /data-hide-after|data-timed-sections/, "Pages without a time do not change");
    const only = await html(pageId, [prose("notice", { hideAfter })], ended);
    assert.doesNotMatch(only, /Words of notice/);
    assert.match(only, /<h1[^>]*>[^<]*Published Page &amp; context/, "The title stays when every section has ended");
  }
  // The analytics choice and the footer link's anchor stay when the section that names them has a time.
  const choices = { id: "choices", type: "headline", visible: true, data: { text: "Your privacy choices", level: 2 } };
  for (const at of [now, ended]) {
    const privacy = await html("privacy", [prose("first"), { ...choices, hideAfter } as PageBlock], at);
    assert.equal((privacy.match(/id="your-privacy-choices"/g) ?? []).length, 1, "One anchor for the footer link");
    assert.match(privacy, /<p class="privacy-choice-control" id="your-privacy-choices"/, "The control stands alone");
  }
  // Only a renderer built with DATA_HUB_PUBLIC=1 has the Data Hub page.
  if (process.env.DATA_HUB_PUBLIC !== "1") return;
  // A timed figure on the Data Hub keeps its own section, so each reader path can remove it.
  const release = electricityProjection();
  const hub = async (extra: Partial<PageBlock>, at: Date) => {
    const read = publishedPageRead("data-hub", rendererSha);
    const { datasetId, releaseId, revision, digest } = release;
    Object.assign(read.page, {
      dataHubCompositionVersion: 1,
      blocks: [
        ...defaultDataHubBlocks(),
        {
          id: "price",
          type: "data_figure",
          order: defaultDataHubBlocks().length,
          visible: true,
          data: { datasetId, version: { mode: "latestApproved" }, display: "expanded" },
          ...extra,
        },
      ],
      datasetFigures: {
        figures: [{ blockId: "price", datasetId, releaseId, revision, digest }],
        releases: [release],
      },
    });
    return render(await projectPublishedPageRead(read, "data-hub", rendererSha, at));
  };
  assert.doesNotMatch(await hub({}, now), /data-block-id="price"/, "Without a time it replaces the built-in chart");
  assert.match(await hub({ hideAfter }, now), new RegExp(`data-block-id="price"[^>]*data-hide-after="${hideAfter}"`));
  assert.doesNotMatch(await hub({ hideAfter }, ended), /data-block-id="price"|data-hide-after="/);
}
const reads = pageIds.map((pageId) => publishedPageRead(pageId, rendererSha));
const sources = retainedHomeSources(rendererSha);
const originalHomeRead = publishedPageRead("home", rendererSha);
const emptyNewsletterRead = {
  ...originalHomeRead,
  page: {
    ...originalHomeRead.page,
    homeCompositionVersion: 2,
    blocks: [...originalHomeRead.page.blocks, createHomeNewsletterBlock("public-empty-newsletter")].map(
      (block, order) => ({ ...block, order }),
    ),
  },
};
const frames = [
  ...fallbackPageIds.map((pageId) => fallbackPageRead(pageId, rendererSha)),
  { ...fallbackPageRead("give", rendererSha), path: "/donate/" },
];
const schedule = await loadScheduleData(scheduleData as BakedScheduleData, {});
const exported = buildScheduleExport(schedule, new Date(schedule.generatedAt));
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const scheduleRead = publishedPageRead("schedule", rendererSha);
const scheduleReceipt = {
  schemaVersion: 1,
  contextRevision: scheduleRead.sourceSeal.contextRevision,
  contextDigest: scheduleRead.sourceSeal.contextDigest,
  code: {
    schemaVersion: 1,
    digestAlgorithm: "sha256",
    buildBatchId: "schedule-budget",
    generation: 5,
    commitSha: rendererSha,
    deploymentId: "schedule-budget",
    contextDigest: "a".repeat(64),
    artifactDigest: "a".repeat(64),
    artifactReceiptDigest: "b".repeat(64),
    mediaManifestDigest: "c".repeat(64),
  },
  source: {
    operationId: "S".repeat(20),
    runtime: { owner: "cloudflare", release: rendererSha },
    contentDigest: "d".repeat(64),
    scheduleDigest: hash(schedule),
    checkedAt: Date.parse(exported.exportedAt),
  },
  generatedAt: schedule.generatedAt,
  exportedAt: exported.exportedAt,
  inputDigest: hash({ data: schedule, exported }),
};
const scheduleReply = {
  kind: "page",
  published: {
    ...scheduleRead,
    sourceSeal: { ...scheduleRead.sourceSeal, codeGeneration: 5 },
    schedule: { data: schedule, exported, receipt: scheduleReceipt },
  },
  receipt: {
    schemaVersion: 1,
    pageId: "schedule",
    operationId: "S".repeat(20),
    sourceVersion: 7,
    snapshotDigest: "a".repeat(64),
    path: "/schedule/",
    ownedPaths: ["/schedule/"],
    rendererSha,
    generation: 5,
    operationGeneration: 5,
    codeGeneration: 5,
    visible: true,
    admissionRevision: 2,
    contextDigest: scheduleRead.sourceSeal.contextDigest,
  },
};
const bundle = await build({
  stdin: {
    resolveDir: repo,
    contents: `
  import { renderPublishedPage, renderPublicPageContext, rendererSha } from './site/.public-page-renderer/server/entry.mjs';
  import { projectPublishedPageRead } from './site/src/lib/published-page-render.ts';
  import { projectPublicPageContextRead } from './site/src/lib/public-page-context-render.ts';
  import { createNoBuildPageWorker } from './workers/src/no-build-page-worker.ts';
  const emptyNewsletterRead = ${JSON.stringify(emptyNewsletterRead)};
  const reads = ${JSON.stringify(reads)}; const frames = ${JSON.stringify(frames)}; const sources = ${JSON.stringify(sources)};
  export default { async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/schedule/') {
      let decisions = 0;
      const worker = createNoBuildPageWorker({ rendererSha, rendererReady: true,
        cache: { match: async () => undefined, put: async () => {} },
        // No simulated recheck delay: a sleep plus a wall-clock limit made a hosted
        // runner's speed decide this check. tests/no-build-page-worker.test.ts covers
        // budget exhaustion with fake timers; the byte limits below bound render work.
        getDecision: async () => { decisions++; return ${JSON.stringify(scheduleReply)}; },
        render: renderPublishedPage, readWithdrawal: async () => null,
        fetchAsset: async () => new Response(null, {status: 503}),
        now: () => new Date(${JSON.stringify(schedule.generatedAt)}) });
      const response = await worker.fetch(request);
      if (decisions !== 2) throw new Error('Schedule must read authority before and after rendering');
      return response ?? new Response(null, {status: 404});
    }
    if (url.searchParams.has('fallback')) {
      const frame = frames.find(frame => frame.path === url.pathname);
      if (!frame) return new Response(null, { status: 404 });
      const content = await projectPublicPageContextRead(frame, rendererSha, new Date(${JSON.stringify(now.toISOString())}), frame.pageId === 'home' ? {homeSources:sources} : {});
      return new Response(await renderPublicPageContext(content), { headers: { 'content-type': 'text/html' } });
    }
    const read = url.pathname === "/" && url.searchParams.has("empty-newsletter") ? emptyNewsletterRead : reads.find(read => read.page.path === url.pathname);
    if (!read) return new Response(null, { status: 404 });
    const content = await projectPublishedPageRead(read, read.page.pageId, rendererSha, new Date(${JSON.stringify(now.toISOString())}), read.page.pageId === 'home' ? sources : undefined);
    const html = await renderPublishedPage(content);
    return new Response(html, { headers: { 'content-type': 'text/html' } });
  } };
`,
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "esm",
});
const runtime = new Miniflare({
  workers: [
    {
      config: {
        name: "public-page-runtime",
        type: "worker",
        compatibilityDate: "2026-07-09",
        manifest: {
          mainModule: "index.js",
          modules: { "index.js": { type: "esm", contents: bundle.outputFiles[0].text } },
        },
      },
      dev: { outboundService: { type: "fetcher", handler: () => new WorkerResponse(null, { status: 502 }) } },
    },
  ],
});
try {
  await runtime.ready;
  // Use the corrected monthly provider shape, including descriptions and the
  // DST transition. The worker serves cms-page-no-build only when its own
  // render and authority recheck finish; the byte limits bound render work.
  assert(schedule.days.broadcast.length >= 30, "Monthly schedule render coverage");
  assert(schedule.days.broadcast.reduce((count, day) => count + day.entries.length, 0) >= 1_000);
  for (const sample of ["cold", "warm"]) {
    const started = performance.now();
    const response = await runtime.dispatchFetch("https://dev-public.example.org/schedule/");
    const html = await response.text();
    const elapsedMs = performance.now() - started;
    const serverTiming = response.headers.get("server-timing");
    assert.equal(response.status, 200, `Schedule ${sample}: ${serverTiming}`);
    assert.equal(response.headers.get("x-njpbs-content-source"), "cms-page-no-build");
    assert(serverTiming, `Schedule ${sample} returns phase timings`);
    assert(Buffer.byteLength(html) < 1_800_000, "Schedule HTML payload includes only display data");
    const embedded = html.match(/<script[^>]*data-now-next-data[^>]*>([\s\S]*?)<\/script>/);
    assert(embedded, "Now/next data is present");
    assert(Buffer.byteLength(embedded[1]) < 160_000, "Now/next payload excludes full feed metadata");
    assert.deepEqual(
      JSON.parse(embedded[1]),
      schedule.days.broadcast.map(({ date, callsign, entries }) => ({
        date,
        callsign,
        entries: entries.map(({ title, episodeTitle, startsAt, endsAt }) => ({
          title,
          ...(episodeTitle === undefined ? {} : { episodeTitle }),
          startsAt,
          endsAt,
        })),
      })),
    );
    assert.equal((html.match(/data-schedule-day-template(?=[\s>])/g) ?? []).length, schedule.days.broadcast.length);
    console.log(
      JSON.stringify({
        event: "schedule-render-budget",
        sample,
        days: schedule.days.broadcast.length,
        bytes: Buffer.byteLength(html),
        elapsedMs,
        serverTiming,
      }),
    );
  }
  const compiled = await import(new URL("../.public-page-renderer/server/entry.mjs", import.meta.url).href);
  const homeBannerRead = publishedPageRead("home", rendererSha);
  const bannerSetting = homeBannerRead.settings.find((setting) => setting.id === "public-homepage-banner")!;
  const disabledHomeRead = structuredClone(homeBannerRead);
  const disabledSetting = disabledHomeRead.settings.find((setting) => setting.id === "public-homepage-banner")!;
  (disabledSetting.published.values as { enabled: boolean }).enabled = false;
  const disabledHomeContent = await projectPublishedPageRead(disabledHomeRead, "home", rendererSha, now, sources);
  assert.doesNotMatch(await compiled.renderPublishedPage(disabledHomeContent), /aria-label="Homepage announcement"/);
  const innerRead = publishedPageRead("contact", rendererSha);
  innerRead.settings.push(bannerSetting);
  const innerContent = await projectPublishedPageRead(innerRead, "contact", rendererSha, now);
  assert.doesNotMatch(await compiled.renderPublishedPage(innerContent), /aria-label="Homepage announcement"/);
  for (const scenario of [
    { pageId: "about", theme: "nj-decides", enabled: true, heading: true },
    { pageId: "about", theme: "default", enabled: true, heading: false },
    { pageId: "about", theme: "nj-decides", enabled: false, heading: true },
    { pageId: "contact", theme: "nj-decides", enabled: true, heading: false },
  ]) {
    const read = publishedPageRead(scenario.pageId, rendererSha);
    Object.assign(read.page, { pageTheme: scenario.theme });
    const electionSetting = structuredClone(bannerSetting);
    Object.assign(electionSetting.published, { schemaVersion: 2 });
    Object.assign(electionSetting.published.values, {
      enabled: scenario.enabled,
      njDecides: true,
      message: "Published election announcement",
    });
    read.settings.push(electionSetting);
    const content = await projectPublishedPageRead(read, scenario.pageId, rendererSha, now);
    const html = await compiled.renderPublishedPage(content);
    assert.equal(
      (html.match(/data-nj-decides-band(?=[\s>])/g) ?? []).length,
      1,
      `One election identity: ${JSON.stringify(scenario)}`,
    );
    assert.equal(html.includes('data-page-theme="nj-decides"'), scenario.heading);
    assert.equal(html.includes('aria-label="Election announcement"'), scenario.enabled && !scenario.heading);
  }
  await checkHideAfter(compiled.renderPublishedPage);
  const aboutRead = publishedPageRead("about", rendererSha);
  const [aboutActions, ...aboutSections] = pageCompositionSeed("about")!.blocks;
  const added = [
    { id: "added-divider", type: "divider", visible: true, data: {} },
    {
      id: "added-heading",
      type: "prose",
      visible: true,
      data: {
        content: {
          type: "doc",
          content: [{ type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Added heading" }] }],
        },
      },
    },
    {
      id: "added-cards",
      type: "card_grid",
      visible: true,
      data: { cards: [{ title: "Added card", href: "/contact/" }] },
    },
  ] as PageBlock[];
  // Staff order wins over the section names that older About records keep.
  const aboutOrder = [aboutActions!, ...aboutSections.slice(4), ...added, ...aboutSections.slice(0, 4)];
  aboutRead.page.blocks = aboutOrder.map((block, order) => ({ ...block, order }));
  const aboutHtml = await compiled.renderPublishedPage(
    await projectPublishedPageRead(aboutRead, "about", rendererSha, now),
  );
  const aboutPositions = aboutOrder
    .filter((block) => !added.includes(block))
    .map((block) => aboutHtml.indexOf(`data-block-id="${block.id}"`));
  assert(
    aboutPositions.every((position, i) => position >= 0 && (i === 0 || aboutPositions[i - 1]! < position)),
    "About shows its blocks in the saved order",
  );
  assert.match(aboutHtml, /class="public-page__actions"/);
  const divider = aboutHtml.slice(aboutPositions[5], aboutPositions[6]);
  assert.match(divider, /<hr/, "An added block stays between its neighbors");
  assert.match(
    aboutHtml,
    /<h4 class="card-grid__title"><a href="\/contact\/">Added card</,
    "A generated heading follows the text section before it",
  );
  // The same page with every section name removed and its blocks in a new order.
  const reorderedServicePage = async (pageId: "watch" | "live" | "kids") => {
    const read = publishedPageRead(pageId, rendererSha);
    const { schedule: liveSchedule, sourceSeal } = scheduleReply.published;
    if (pageId === "live") Object.assign(read, { schedule: liveSchedule, sourceSeal });
    const [first, ...rest] = pageCompositionSeed(pageId)!.blocks;
    const blocks = [first!, ...rest.reverse()].map((block, order) => ({ ...block, section: undefined, order }));
    read.page.blocks = blocks;
    read.page.assets = Object.fromEntries(
      pageSeedAssetIds().map((id) => {
        const { mimeType, width, height } = pageSeedAsset(id)!;
        return [id, { url: `https://media.njpbs.org/cms-media/${id}/card.jpg`, mimeType, width, height }];
      }),
    );
    const html = await compiled.renderPublishedPage(await projectPublishedPageRead(read, pageId, rendererSha, now));
    const positions = blocks.map((block) => html.indexOf(`data-block-id="${block.id}"`));
    assert(
      positions.every((position, i) => position >= 0 && (i === 0 || positions[i - 1]! < position)),
      `${pageId} shows its blocks in the saved order`,
    );
    return { html, firstBlock: positions[0]! };
  };
  const [watch, live, kids] = await Promise.all((["watch", "live", "kids"] as const).map(reorderedServicePage));
  // The player is in the page itself, so a visitor without JavaScript sees it above the blocks.
  const player = live!.html.indexOf('title="PBS livestream"');
  assert(player >= 0 && player < live!.firstBlock, "Live keeps its player above the blocks");
  // Kids stays child-directed by its page id and path, not by a section name.
  const childDirected = 'name="njpbs-child-directed"';
  assert(kids!.html.includes(childDirected) && !watch!.html.includes(childDirected), "Only Kids is child-directed");
  assert(!/analytics-consent|googletagmanager/.test(kids!.html), "Kids has no analytics");
  const staffRead = publishedPageRead("staff", rendererSha);
  const staffProfile = staffRead.authors[0] as Record<string, unknown>;
  staffProfile.photo = {
    url: "https://media.njpbs.org/cms-media/staff/portrait.webp",
    mimeType: "image/webp",
    width: 800,
    height: 800,
    focalX: 0.5,
    focalY: 0.5,
    credit: "Public portrait credit",
  };
  staffProfile.email = "PRIVATE working email";
  staffProfile.role = "PRIVATE working role";
  const staffContent = await projectPublishedPageRead(staffRead, "staff", rendererSha, now);
  const staffHtml = await compiled.renderPublishedPage(staffContent);
  const staffAuthorLink = 'href="/authors/ada-reporter/"';
  for (const value of [
    "Ada Reporter",
    "Statehouse reporter",
    "Covers the Legislature for NJ PBS.",
    staffAuthorLink,
    'href="https://x.com/adareporter"',
    'src="https://media.njpbs.org/cms-media/staff/portrait.webp"',
    "Public portrait credit",
  ])
    assert(staffHtml.includes(value), value);
  assert.doesNotMatch(staffHtml, /PRIVATE/);
  assert.equal(staffHtml.split(staffAuthorLink).length - 1, 1);
  assert.ok(staffHtml.includes(staffPage.edited.title));
  assert.ok(staffHtml.includes(staffPage.edited.description));
  assert.ok(staffHtml.indexOf('data-block-id="staff-contact"') > staffHtml.indexOf(staffAuthorLink));
  assert.ok(staffHtml.includes(staffPage.edited.blocks[0].data.content.content[0].content[0].text));
  const restoredStaff = { ...staffRead, page: { ...staffRead.page, ...staffPage.before } };
  const restoredStaffContent = await projectPublishedPageRead(restoredStaff, "staff", rendererSha, now);
  const restoredStaffHtml = await compiled.renderPublishedPage(restoredStaffContent);
  assert.ok(restoredStaffHtml.includes(staffPage.before.title));
  assert.ok(restoredStaffHtml.includes(staffPage.before.description));
  assert.doesNotMatch(restoredStaffHtml, /data-block-id="staff-contact"/);
  assert.equal(restoredStaffHtml.split(staffAuthorLink).length - 1, 1);
  const emptyResponse = await runtime.dispatchFetch("https://dev-public.example.org/?empty-newsletter");
  assert.equal(emptyResponse.status, 200);
  const emptyNewsletterHtml = await emptyResponse.text();
  assert.doesNotMatch(
    emptyNewsletterHtml,
    /Choose a newsletter for this block|standard newsletter band appears|data-cms-draft-placeholder|id="newsletter-band-heading"/,
  );
  assert.equal((emptyNewsletterHtml.match(/data-home-section="home-newsletter"/g) ?? []).length, 1);
  assert.ok(emptyNewsletterHtml.includes('id="public-empty-newsletter-heading">Get the NJ PBS email newsletter</h2>'));
  assert.ok(emptyNewsletterHtml.includes("Station news and programming updates, delivered to your inbox."));
  assert.ok(emptyNewsletterHtml.includes('src="/brand/newsletter/abstract-blue-folds.webp"'));
  assert.ok(emptyNewsletterHtml.includes(`href="${escapeHtml(DEFAULT_PUBLIC_SITE_CHROME_SETTINGS.newsletterHref)}"`));
  assert.ok(emptyNewsletterHtml.includes("Sign up by email</a>"));
  const emptyContent = await projectPublishedPageRead(emptyNewsletterRead, "home", rendererSha, now, sources);
  assert.deepEqual(comparePostHtml(emptyNewsletterHtml, await compiled.renderPublishedPage(emptyContent)), []);
  if (process.argv.includes("--write-review")) {
    const directory = new URL("../../scratch/home-newsletter-proof/", import.meta.url);
    await cp(new URL("../.public-page-renderer/client/", import.meta.url), directory, { recursive: true });
    await writeFile(new URL("empty-public-actual.html", directory), emptyNewsletterHtml);
  }
  for (const read of reads) {
    const response = await runtime.dispatchFetch(`https://dev-public.example.org${read.page.path}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assertPublishedResources(html, read.page.path, "https://dev-public.example.org");
    assert.deepEqual(refusedInlineScripts(html), [], `${read.page.path} has an inline script without a hash`);
    const baseline = await readFile(
      new URL(`../.public-page-static-fixtures${read.page.path}index.html`, import.meta.url),
      "utf8",
    );
    assert.deepEqual(comparePostHtml(baseline, html), [], `Full-build/workerd Page parity for ${read.page.pageId}`);
    if (read.page.path === "/newsletters/") await checkNewslettersSignup(html);
    else assert.doesNotMatch(html, /id="njpbssignup"/);
    assert(!html.includes("PRIVATE"));
    if (read.page.pageId === "home") {
      const bannerIndex = html.indexOf('aria-label="Homepage announcement"');
      const heroIndex = html.indexOf("data-home-hero");
      assert(bannerIndex >= 0 && heroIndex > bannerIndex, "Enabled Home banner precedes the hero");
      assert(html.includes("Published Home announcement"));
    } else assert.doesNotMatch(html, /aria-label="Homepage announcement"/);
    const content = await projectPublishedPageRead(
      read,
      read.page.pageId,
      rendererSha,
      now,
      read.page.pageId === "home" ? sources : undefined,
    );
    assert.deepEqual(comparePostHtml(html, await compiled.renderPublishedPage(content)), []);
    if (read.page.pageId === "give" || read.page.pageId === "passport") {
      assertGivingPageOrder(html, ["giving-actions", "giving-cards", "giving-notice"]);
    }
    if (read.page.path === "/newsletters/") {
      const moved = structuredClone(read);
      const pageBlocks: PageBlock[] = moved.page.blocks;
      const signup = pageBlocks.find((block) => block.type === "embed_anchor")!;
      moved.page.blocks = [signup, ...pageBlocks.filter((block) => block !== signup)].map((block, order) => ({
        ...block,
        order,
      }));
      const movedContent = await projectPublishedPageRead(moved, moved.page.pageId, rendererSha, now);
      const movedHtml = await compiled.renderPublishedPage(movedContent);
      assert.equal((movedHtml.match(/id="njpbssignup"/g) ?? []).length, 1);
      assert(
        movedHtml.indexOf('id="njpbssignup"') < movedHtml.indexOf('data-block-id="row"'),
        "Signup follows staff ordering",
      );
      moved.page.blocks[0].visible = false;
      const hiddenContent = await projectPublishedPageRead(moved, moved.page.pageId, rendererSha, now);
      assert.doesNotMatch(await compiled.renderPublishedPage(hiddenContent), /id="njpbssignup"/);
    }
    await assert.rejects(() => compiled.renderPublishedPage({ ...content, kind: "private-preview" }));
    await assert.rejects(() =>
      compiled.renderPublishedPage({ ...content, target: { ...content.target, rendererSha: "f".repeat(40) } }),
    );
  }
  const donateAlias = await readFile(
    new URL("../.public-page-static-fixtures/donate/index.html", import.meta.url),
    "utf8",
  );
  assert.match(donateAlias, /rel="canonical" href="https:\/\/njpbs\.org\/give\/"/);
  assert.match(donateAlias, /href="\/give\/">Continue to/);
  execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL("../node_modules/astro/bin/astro.mjs", import.meta.url)),
      "build",
      "--config",
      "astro.public-page-fixtures.config.mjs",
    ],
    {
      cwd: site,
      stdio: "inherit",
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        NODE_ENV: "production",
        CMS_CONTENT_MODE: "published",
        CMS_DEPLOYMENT_ENVIRONMENT: "development",
        CMS_DEV_FROZEN_BUILD: "1",
        CMS_OFFLINE_BUILD: "1",
        CMS_PAGE_FIXTURE_FALLBACK: "1",
        PUBLIC_GA4_REQUIRED: "0",
        PUBLIC_REPORT_REQUIRED: "0",
        PUBLIC_SHARE_REQUIRED: "0",
        CMS_COMPILED_RENDERER_SHA: rendererSha,
        ASTRO_TELEMETRY_DISABLED: "1",
        SCHEDULE_DATA_PATH: scheduleDataPath,
      },
    },
  );
  for (const frame of frames) {
    const response = await runtime.dispatchFetch(`https://dev-public.example.org${frame.path}?fallback`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assertPublishedResources(html, frame.path, "https://dev-public.example.org");
    const baseline = await readFile(
      new URL(`../.public-page-static-fixtures${frame.path}index.html`, import.meta.url),
      "utf8",
    );
    assert.deepEqual(comparePostHtml(baseline, html), [], `Full-build/workerd frame parity for ${frame.pageId}`);
    assert(!html.includes("PRIVATE"));
    if (frame.pageId === "staff") {
      assert.equal(html.split(staffAuthorLink).length - 1, 1);
      assert.doesNotMatch(html, /data-block-id="staff-contact"/);
    }
    const content = await projectPublicPageContextRead(
      frame,
      rendererSha,
      now,
      frame.pageId === "home" ? { homeSources: sources } : {},
    );
    assert.deepEqual(comparePostHtml(html, await compiled.renderPublicPageContext(content)), []);
    await assert.rejects(() =>
      compiled.renderPublicPageContext({ ...content, target: { ...content.target, sourceVersion: 1 } }),
    );
    await assert.rejects(() =>
      compiled.renderPublicPageContext({ ...content, target: { ...content.target, rendererSha: "f".repeat(40) } }),
    );
  }
  console.log(
    JSON.stringify({
      event: "compiled-public-page-parity",
      rendererSha,
      pages: pageIds,
      committedFrames: frames.map((frame) => frame.path),
      network: "denied",
    }),
  );
} finally {
  await runtime.dispose();
}
