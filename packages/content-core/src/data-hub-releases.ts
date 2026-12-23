import type { DatasetPublicProjection } from "./data-figure.ts";
import { applyHubAbsence, hubAbsenceProblem, isHubAbsence } from "./data-hub-absence.ts";
import { applyHubBudget, hubBudgetProblem, isHubBudget } from "./data-hub-budget.ts";
import { applyHubElectricity, hubElectricityProblem, isHubElectricity } from "./data-hub-electricity.ts";
import { applyHubFamilyCare, hubFamilyCareProblem, isHubFamilyCare } from "./data-hub-familycare.ts";
import { applyHubGraduation, hubGraduationProblem, isHubGraduation } from "./data-hub-graduation.ts";
import { applyHubIncome, hubIncomeProblem, isHubIncome } from "./data-hub-income.ts";
import { applyHubInflation, hubInflationProblem, isHubInflation } from "./data-hub-inflation.ts";
import { applyHubJobs, hubJobsProblem, isHubJobs } from "./data-hub-jobs.ts";
import { applyHubPermits, hubPermitsProblem, isHubPermits } from "./data-hub-permits.ts";
import { applyHubPrecipitation, hubPrecipitationProblem, isHubPrecipitation } from "./data-hub-precipitation.ts";
import { applyHubPropertyTax, hubPropertyTaxProblem, isHubPropertyTax } from "./data-hub-property-tax.ts";
import { applyHubRent, hubRentProblem, isHubRent } from "./data-hub-rent.ts";
import { applyHubSnap, hubSnapProblem, isHubSnap } from "./data-hub-snap.ts";
import { applyHubTemperature, hubTemperatureProblem, isHubTemperature } from "./data-hub-temperature.ts";
import { applyHubUnemployment, hubUnemploymentProblem, isHubUnemployment } from "./data-hub-unemployment.ts";
import { applyHubUninsured, hubUninsuredProblem, isHubUninsured } from "./data-hub-uninsured.ts";
import { applyHubVoters, hubVotersProblem, isHubVoters } from "./data-hub-voters.ts";
import { applyHubWage, hubWageProblem, isHubWage } from "./data-hub-wage.ts";
import type { DatasetMargin } from "./datasets.ts";

/** Data Hub figures that an approved dataset release can replace, by figure id. */
const HUB_RELEASES = {
  electricity: {
    name: "electricity price",
    short: "electricity",
    is: isHubElectricity,
    problem: hubElectricityProblem,
    apply: applyHubElectricity,
  },
  familycare: {
    name: "FamilyCare figure",
    short: "FamilyCare",
    is: isHubFamilyCare,
    problem: hubFamilyCareProblem,
    apply: applyHubFamilyCare,
  },
  graduation: {
    name: "graduation rate",
    short: "graduation",
    is: isHubGraduation,
    problem: hubGraduationProblem,
    apply: applyHubGraduation,
  },
  industryjobs: {
    name: "jobs figure",
    short: "jobs",
    is: isHubJobs,
    problem: hubJobsProblem,
    apply: applyHubJobs,
  },
  inflationmetro: {
    name: "metro inflation rate",
    short: "metro inflation",
    is: isHubInflation,
    problem: hubInflationProblem,
    apply: applyHubInflation,
  },
  minimumwage: {
    name: "minimum wage",
    short: "minimum wage",
    is: isHubWage,
    problem: hubWageProblem,
    apply: applyHubWage,
  },
  housingpermits: {
    name: "housing permits figure",
    short: "housing permits",
    is: isHubPermits,
    problem: hubPermitsProblem,
    apply: applyHubPermits,
  },
  precipitation: {
    name: "precipitation figure",
    short: "precipitation",
    is: isHubPrecipitation,
    problem: hubPrecipitationProblem,
    apply: applyHubPrecipitation,
  },
  propertytax: {
    name: "property tax bill",
    short: "property tax",
    is: isHubPropertyTax,
    problem: hubPropertyTaxProblem,
    apply: applyHubPropertyTax,
  },
  medianincome: {
    name: "household income",
    short: "household income",
    is: isHubIncome,
    problem: hubIncomeProblem,
    apply: applyHubIncome,
  },
  medianrent: {
    name: "median rent",
    short: "median rent",
    is: isHubRent,
    problem: hubRentProblem,
    apply: applyHubRent,
  },
  schoolabsence: {
    name: "chronic absence rate",
    short: "chronic absence",
    is: isHubAbsence,
    problem: hubAbsenceProblem,
    apply: applyHubAbsence,
  },
  snap: {
    name: "SNAP figure",
    short: "SNAP",
    is: isHubSnap,
    problem: hubSnapProblem,
    apply: applyHubSnap,
  },
  statebudget: {
    name: "state budget",
    short: "state budget",
    is: isHubBudget,
    problem: hubBudgetProblem,
    apply: applyHubBudget,
  },
  temperature: {
    name: "temperature figure",
    short: "temperature",
    is: isHubTemperature,
    problem: hubTemperatureProblem,
    apply: applyHubTemperature,
  },
  unemployment: {
    name: "unemployment rate",
    short: "unemployment",
    is: isHubUnemployment,
    problem: hubUnemploymentProblem,
    apply: applyHubUnemployment,
  },
  uninsured: {
    name: "uninsured rate",
    short: "uninsured rate",
    is: isHubUninsured,
    problem: hubUninsuredProblem,
    apply: applyHubUninsured,
  },
  voterregistration: {
    name: "voter registration",
    short: "voter registration",
    is: isHubVoters,
    problem: hubVotersProblem,
    apply: applyHubVoters,
  },
} as const;
export type HubReleaseFigure = keyof typeof HUB_RELEASES;
/** Figures that draw the categories of a release: industries, grades, age groups, counties, climate normals and others. */
const SHOW_CATEGORIES: HubReleaseFigure[] = [
  "familycare",
  "graduation",
  "industryjobs",
  "precipitation",
  "schoolabsence",
  "statebudget",
  "temperature",
  "uninsured",
  "voterregistration",
];
/** Figures that draw the margin of error of every estimate in a release. */
const SHOW_MARGINS: HubReleaseFigure[] = ["medianincome", "medianrent", "uninsured"];
type Release = DatasetPublicProjection["release"];

/** The Data Hub figure this release describes, or null. */
export function hubReleaseFigure(release: Release): HubReleaseFigure | null {
  return (Object.keys(HUB_RELEASES) as HubReleaseFigure[]).find((id) => HUB_RELEASES[id].is(release)) ?? null;
}
export const hubReleaseName = (id: HubReleaseFigure): string => HUB_RELEASES[id].name;
/** Staff message when a Data Hub Page holds a second data figure for one Hub figure. */
export const hubReleaseRepeated = (id: HubReleaseFigure): string =>
  `The Data Hub shows one ${HUB_RELEASES[id].name}. Keep one ${HUB_RELEASES[id].short} data figure.`;
/** The form path of the first margin of error in a release, or null. */
function marginPath(release: Release): string | null {
  const lists: [string, DatasetMargin[]][] = [
    ["points", release.points],
    ...(release.breakdowns ?? []).map(({ rows }, index): [string, DatasetMargin[]] => [
      `breakdowns.${index}.rows`,
      rows,
    ]),
    ["comparators", release.comparators],
  ];
  if (release.marginOfError !== undefined) return "marginOfError";
  for (const [path, rows] of lists) {
    const index = rows.findIndex((row) => row.marginOfError !== undefined);
    if (index >= 0) return `${path}.${index}.marginOfError`;
  }
  return null;
}
/** Staff message for a release the Hub cannot show, or null. */
export function hubReleaseProblem(release: Release): string | null {
  const id = hubReleaseFigure(release);
  if (!id) return null;
  const problem = HUB_RELEASES[id].problem(release);
  if (problem) return problem;
  const margin = SHOW_MARGINS.includes(id) ? null : marginPath(release);
  if (margin)
    return `${margin}: The Data Hub ${HUB_RELEASES[id].name} does not show margins of error. Remove them from this release.`;
  if (!release.breakdowns || SHOW_CATEGORIES.includes(id)) return null;
  // The others must not take categories and hide them from readers.
  return `breakdowns: The Data Hub ${HUB_RELEASES[id].name} does not show categories. Remove them from this release.`;
}
/** Replace the compiled record of the figure this release describes. */
export function applyHubRelease(html: string, projection: DatasetPublicProjection, downloadOrigin?: string): string {
  const id = hubReleaseFigure(projection.release);
  if (!id) throw new Error("This release does not describe a Data Hub figure.");
  return HUB_RELEASES[id].apply(html, projection, downloadOrigin);
}
