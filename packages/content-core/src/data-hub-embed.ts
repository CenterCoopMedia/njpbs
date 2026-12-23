import { hubAbsenceEmbed, type HubAbsenceMetric } from "./data-hub-absence.ts";
import { hubBudgetEmbed, type HubBudgetMetric } from "./data-hub-budget.ts";
import { hubElectricityEmbed, readHubElectricity, readHubRelease } from "./data-hub-electricity.ts";
import { hubFamilyCareEmbed, type HubFamilyCareMetric } from "./data-hub-familycare.ts";
import { hubGraduationEmbed, type HubGraduationMetric } from "./data-hub-graduation.ts";
import { hubIncomeEmbed, type HubIncomeMetric } from "./data-hub-income.ts";
import { hubInflationEmbed, type HubInflationMetric } from "./data-hub-inflation.ts";
import { hubJobsEmbed, type HubJobsMetric } from "./data-hub-jobs.ts";
import { HUB_SCHEDULED_FIGURES, hubMetricOn, newJerseyDate } from "./data-hub-schedule.ts";
import { hubPermitsEmbed, type HubPermitsMetric } from "./data-hub-permits.ts";
import { hubPrecipitationEmbed, type HubPrecipitationMetric } from "./data-hub-precipitation.ts";
import { hubPropertyTaxEmbed, type HubPropertyTaxMetric } from "./data-hub-property-tax.ts";
import { hubRentEmbed, type HubRentMetric } from "./data-hub-rent.ts";
import { hubSnapEmbed, type HubSnapMetric } from "./data-hub-snap.ts";
import { hubTemperatureEmbed, type HubTemperatureMetric } from "./data-hub-temperature.ts";
import { hubUnemploymentEmbed, type HubUnemploymentMetric } from "./data-hub-unemployment.ts";
import { hubUninsuredEmbed, type HubUninsuredMetric } from "./data-hub-uninsured.ts";
import { hubVotersEmbed, type HubVotersMetric } from "./data-hub-voters.ts";
import { hubWageEmbed, type HubWageMetric } from "./data-hub-wage.ts";
import { SECURITY_HEADER_BASELINE } from "./public-security-headers";

const basePath = /^\/data\/figures\/([a-z0-9-]+)\/embed\/?$/;
const savedPath = /^\/data\/figures\/[a-z0-9-]+\/embed\/(?:number|\d{4}-\d{2}-\d{2}\/(?:chart|number))\/$/;
const embedFamily = /^\/data\/figures\/[^/]+\/embed(?:\/|$)/;

/** Figures whose latest embed shows the record in the Hub page being served. */
const releaseEmbeds: Record<string, (shell: string, hub: string, view: "chart" | "number", day: string) => string> = {
  electricity(shell, hub, view) {
    const metric = readHubElectricity(hub);
    return metric ? hubElectricityEmbed(shell, metric, view) : shell;
  },
  familycare(shell, hub, view) {
    const metric = readHubRelease<HubFamilyCareMetric>(hub, "familycare");
    return metric ? hubFamilyCareEmbed(shell, metric, view) : shell;
  },
  graduation(shell, hub, view) {
    const metric = readHubRelease<HubGraduationMetric>(hub, "graduation");
    return metric ? hubGraduationEmbed(shell, metric, view) : shell;
  },
  industryjobs(shell, hub, view) {
    const metric = readHubRelease<HubJobsMetric>(hub, "industryjobs");
    return metric ? hubJobsEmbed(shell, metric, view) : shell;
  },
  inflationmetro(shell, hub, view) {
    const metric = readHubRelease<HubInflationMetric>(hub, "inflationmetro");
    return metric ? hubInflationEmbed(shell, metric, view) : shell;
  },
  minimumwage(shell, hub, view, day) {
    const metric = readHubRelease<HubWageMetric>(hub, "minimumwage");
    return metric ? hubWageEmbed(shell, hubMetricOn(metric, day), view) : shell;
  },
  housingpermits(shell, hub, view) {
    const metric = readHubRelease<HubPermitsMetric>(hub, "housingpermits");
    return metric ? hubPermitsEmbed(shell, metric, view) : shell;
  },
  precipitation(shell, hub, view) {
    const metric = readHubRelease<HubPrecipitationMetric>(hub, "precipitation");
    return metric ? hubPrecipitationEmbed(shell, metric, view) : shell;
  },
  propertytax(shell, hub, view) {
    const metric = readHubRelease<HubPropertyTaxMetric>(hub, "propertytax");
    return metric ? hubPropertyTaxEmbed(shell, metric, view) : shell;
  },
  medianincome(shell, hub, view) {
    const metric = readHubRelease<HubIncomeMetric>(hub, "medianincome");
    return metric ? hubIncomeEmbed(shell, metric, view) : shell;
  },
  medianrent(shell, hub, view) {
    const metric = readHubRelease<HubRentMetric>(hub, "medianrent");
    return metric ? hubRentEmbed(shell, metric, view) : shell;
  },
  schoolabsence(shell, hub, view) {
    const metric = readHubRelease<HubAbsenceMetric>(hub, "schoolabsence");
    return metric ? hubAbsenceEmbed(shell, metric, view) : shell;
  },
  snap(shell, hub, view) {
    const metric = readHubRelease<HubSnapMetric>(hub, "snap");
    return metric ? hubSnapEmbed(shell, metric, view) : shell;
  },
  statebudget(shell, hub, view) {
    const metric = readHubRelease<HubBudgetMetric>(hub, "statebudget");
    return metric ? hubBudgetEmbed(shell, metric, view) : shell;
  },
  temperature(shell, hub, view) {
    const metric = readHubRelease<HubTemperatureMetric>(hub, "temperature");
    return metric ? hubTemperatureEmbed(shell, metric, view) : shell;
  },
  unemployment(shell, hub, view) {
    const metric = readHubRelease<HubUnemploymentMetric>(hub, "unemployment");
    return metric ? hubUnemploymentEmbed(shell, metric, view) : shell;
  },
  uninsured(shell, hub, view) {
    const metric = readHubRelease<HubUninsuredMetric>(hub, "uninsured");
    return metric ? hubUninsuredEmbed(shell, metric, view) : shell;
  },
  voterregistration(shell, hub, view) {
    const metric = readHubRelease<HubVotersMetric>(hub, "voterregistration");
    return metric ? hubVotersEmbed(shell, hub, metric, view) : shell;
  },
};

/** Only the script-free public figure documents allow third-party framing.
 * The latest embed of every figure shows the record in the Hub page being served.
 * The latest embed of a figure with an announced value changes on that value's first New Jersey day. */
export function serveDataHubEmbed(
  request: Request,
  fetchAsset: (request: Request) => Promise<Response>,
  hubPage: () => Promise<Response | null> = () => fetchAsset(new Request(new URL("/data-hub/", request.url))),
  now: () => number = Date.now,
): Response | Promise<Response> | null {
  const url = new URL(request.url);
  const base = basePath.exec(url.pathname);
  if (!embedFamily.test(url.pathname)) return null;
  const headers = new Headers(SECURITY_HEADER_BASELINE);
  headers.delete("x-frame-options");
  headers.delete("content-security-policy-report-only");
  headers.set(
    "content-security-policy",
    "default-src 'none'; style-src 'unsafe-inline'; font-src https://njpbs.org; img-src 'self' data:; frame-ancestors *; base-uri 'none'; form-action 'none'; object-src 'none'",
  );
  headers.set("referrer-policy", "no-referrer");
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-cache");
  const missing = () =>
    new Response(
      request.method === "HEAD"
        ? null
        : '<!doctype html><html lang="en"><title>Figure not found - NJ PBS</title><h1>Figure not found</h1><p><a href="https://njpbs.org/data-hub/">Visit the NJ PBS Data Hub</a></p></html>',
      { status: 404, headers },
    );
  if (!base && !savedPath.test(url.pathname)) return missing();
  if (!["GET", "HEAD"].includes(request.method)) {
    headers.set("allow", "GET, HEAD");
    return new Response(null, { status: 405, headers });
  }
  if (base) {
    const view = url.searchParams.get("view") ?? "chart";
    const revision = url.searchParams.get("revision");
    if (!["chart", "number"].includes(view) || (revision !== null && !/^\d{4}-\d{2}-\d{2}$/.test(revision)))
      return missing();
    url.pathname =
      `/data/figures/${base[1]}/embed/` + (revision ? `${revision}/${view}/` : view === "number" ? "number/" : "");
  }
  url.search = "";
  const [, figure, saved] = /^\/data\/figures\/([a-z0-9-]+)\/embed\/(.*)$/.exec(url.pathname)!;
  const latest = saved === "" ? "chart" : saved === "number/" ? "number" : undefined;
  const embed = latest && Object.hasOwn(releaseEmbeds, figure) ? releaseEmbeds[figure] : undefined;
  const day = newJerseyDate(now());
  const changesOn = Object.hasOwn(HUB_SCHEDULED_FIGURES, figure) ? HUB_SCHEDULED_FIGURES[figure] : undefined;
  if (changesOn) {
    const started = day >= changesOn;
    if (!started && saved.startsWith(`${changesOn}/`)) return missing();
    if (started && latest) url.pathname = `/data/figures/${figure}/embed/${changesOn}/${latest}/`;
  }
  // Avoid a cached site-shell 304 or partial response carrying a different body.
  return (async () => {
    const asset = await fetchAsset(new Request(url, { method: "GET" }));
    if (asset.status !== 200 || !asset.headers.get("content-type")?.startsWith("text/html")) return missing();
    // The Hub worker already tries its retained copies. A page it will not serve has no current value to show.
    const hub = embed ? await hubPage().catch(() => null) : undefined;
    if (hub && (hub.status === 404 || hub.status === 410)) return missing();
    if (hub !== undefined && hub?.status !== 200) {
      headers.set("cache-control", "no-store");
      return new Response(request.method === "HEAD" ? null : "Figure unavailable", { status: 503, headers });
    }
    if (request.method === "HEAD") return new Response(null, { headers });
    return new Response(embed && hub ? embed(await asset.text(), await hub.text(), latest!, day) : asset.body, {
      headers,
    });
  })();
}
