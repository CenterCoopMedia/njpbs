// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { applyHubRelease } from "../../packages/content-core/src/data-hub-releases";
import { absenceProjection } from "./fixtures/hub-absence";
import { budgetProjection } from "./fixtures/hub-budget";
import { electricityProjection } from "./fixtures/hub-electricity";
import { familyCareProjection } from "./fixtures/hub-familycare";
import { graduationProjection } from "./fixtures/hub-graduation";
import { incomeProjection } from "./fixtures/hub-income";
import { inflationProjection } from "./fixtures/hub-inflation";
import { jobsProjection } from "./fixtures/hub-jobs";
import { permitsProjection } from "./fixtures/hub-permits";
import { precipitationProjection } from "./fixtures/hub-precipitation";
import { propertyTaxProjection } from "./fixtures/hub-property-tax";
import { rentProjection } from "./fixtures/hub-rent";
import { snapProjection } from "./fixtures/hub-snap";
import { temperatureProjection } from "./fixtures/hub-temperature";
import { unemploymentProjection } from "./fixtures/hub-unemployment";
import { uninsuredProjection } from "./fixtures/hub-uninsured";
import { votersProjection } from "./fixtures/hub-voters";
import { wageProjection } from "./fixtures/hub-wage";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const NOTE = "A method note of the release for this check.";
const figures: Record<string, () => DatasetPublicProjection> = {
  absence: absenceProjection,
  budget: budgetProjection,
  electricity: electricityProjection,
  familycare: familyCareProjection,
  graduation: graduationProjection,
  income: incomeProjection,
  inflation: inflationProjection,
  jobs: jobsProjection,
  permits: permitsProjection,
  precipitation: precipitationProjection,
  "property tax": propertyTaxProjection,
  rent: rentProjection,
  snap: snapProjection,
  temperature: temperatureProjection,
  unemployment: unemploymentProjection,
  uninsured: uninsuredProjection,
  voters: votersProjection,
  wage: wageProjection,
};

describe("Method note of a connected Data Hub figure", () => {
  it.each(Object.entries(figures))("shows the note once on the %s card", (_name, projection) => {
    const base = projection();
    const html = applyHubRelease(reader, { ...base, release: { ...base.release, methodNote: NOTE } });
    const window = new Window({ url: "https://njpbs.org/data-hub/", settings: { disableIframePageLoading: true } });
    try {
      window.document.body.innerHTML = `<main class="data-hub">${html}</main>`;
      window.eval(html.match(/<script>([\s\S]*?)<\/script>/i)![1]);
      const cards = [...window.document.querySelectorAll(".measure")].map((card) => card.textContent!);
      expect(cards.join(" ").split(NOTE)).toHaveLength(2);
    } finally {
      window.happyDOM.close();
    }
  });
});
