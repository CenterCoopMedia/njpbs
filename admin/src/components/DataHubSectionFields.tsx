import { editorFieldsForBlock } from "../../../packages/content-core/src/editor-admin";
import type { DataHubSectionData } from "../../../packages/content-core/src/data-hub-composition";
import {
  HUB_ELECTRICITY_SERIES,
  HUB_ELECTRICITY_US_SERIES,
} from "../../../packages/content-core/src/data-hub-electricity";
import {
  HUB_INFLATION_AREA,
  HUB_INFLATION_SERIES,
  HUB_INFLATION_US_SERIES,
} from "../../../packages/content-core/src/data-hub-inflation";
import { HUB_FAMILYCARE_SERIES } from "../../../packages/content-core/src/data-hub-familycare";
import { HUB_GRADUATION_SERIES } from "../../../packages/content-core/src/data-hub-graduation";
import { HUB_INCOME_SERIES } from "../../../packages/content-core/src/data-hub-income";
import { HUB_JOBS_LEVEL_SERIES, HUB_JOBS_SERIES } from "../../../packages/content-core/src/data-hub-jobs";
import { HUB_NORMALS_TITLE } from "../../../packages/content-core/src/data-hub-normals";
import { HUB_PERMITS_SERIES } from "../../../packages/content-core/src/data-hub-permits";
import { HUB_PRECIPITATION_SERIES } from "../../../packages/content-core/src/data-hub-precipitation";
import { HUB_PROPERTY_TAX_SERIES } from "../../../packages/content-core/src/data-hub-property-tax";
import { HUB_RENT_SERIES } from "../../../packages/content-core/src/data-hub-rent";
import { HUB_SNAP_SERIES } from "../../../packages/content-core/src/data-hub-snap";
import { HUB_TEMPERATURE_SERIES } from "../../../packages/content-core/src/data-hub-temperature";
import { HUB_ABSENCE_SERIES } from "../../../packages/content-core/src/data-hub-absence";
import { HUB_BUDGET_SERIES } from "../../../packages/content-core/src/data-hub-budget";
import { HUB_UNINSURED_SERIES } from "../../../packages/content-core/src/data-hub-uninsured";
import { HUB_VOTERS_SERIES } from "../../../packages/content-core/src/data-hub-voters";
import { HUB_WAGE_SERIES } from "../../../packages/content-core/src/data-hub-wage";
import {
  HUB_UNEMPLOYMENT_SERIES,
  HUB_UNEMPLOYMENT_US_SERIES,
} from "../../../packages/content-core/src/data-hub-unemployment";
import type { AdminBlock } from "../lib/block-factory";
import { dataHubSectionSource } from "../lib/data-hub-section-source";
import { FieldRenderer } from "./FieldRenderer";

/** Use the Page field controls; compiled source data has no editing field.
 * An approved electricity, FamilyCare, graduation, household income, jobs, housing permits, median rent,
 * metro inflation, minimum wage, precipitation, property tax, SNAP, temperature, unemployment or uninsured dataset on
 * this Page replaces that record in public. */
export function DataHubSectionFields({
  block,
  usedSections,
  onChange,
}: {
  block: AdminBlock;
  usedSections: readonly string[];
  onChange: (data: Record<string, unknown>, discrete?: boolean) => void;
}) {
  const source = dataHubSectionSource(block.data.sectionId as DataHubSectionData["sectionId"]);
  return (
    <>
      {block.data.sectionId === "electricity" ? (
        <p className="block-preview-note">
          To change the public price, add a Data figure block to this Page, choose the electricity dataset (Source
          series {HUB_ELECTRICITY_SERIES}; U.S. comparisons {HUB_ELECTRICITY_US_SERIES}) and select Latest approved
          release. Approving a new release then updates the Data Hub and its embeds. The price shown here is the
          built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "minimumwage" ? (
        <p className="block-preview-note">
          To change the public rate, add a Data figure block to this Page, choose the minimum wage dataset (Source
          series {HUB_WAGE_SERIES}) and select Latest approved release. The dataset holds one rate for each January 1.
          An announced rate becomes the current rate on its first day in New Jersey, so you can approve it early. The
          rate shown here is the built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "industryjobs" ? (
        <p className="block-preview-note">
          To change the public numbers, add a Data figure block to this Page, choose the jobs dataset (Source series{" "}
          {HUB_JOBS_SERIES}, with the number of jobs from series {HUB_JOBS_LEVEL_SERIES}) and select Latest approved
          release. The dataset holds the change for each of the last 12 months or more, and the industries as
          categories. The release also updates the featured finding. The numbers shown here are the built-in ones.
        </p>
      ) : null}
      {block.data.sectionId === "inflationmetro" ? (
        <p className="block-preview-note">
          To change the public rate, add a Data figure block to this Page, choose the metro inflation dataset (Source
          series {HUB_INFLATION_SERIES}, metro area {HUB_INFLATION_AREA}, with the U.S. rate from series{" "}
          {HUB_INFLATION_US_SERIES}) and select Latest approved release. The dataset holds the 12-month rate for each of
          the last 12 months or more. The rate shown here is the built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "housingpermits" ? (
        <p className="block-preview-note">
          To change the public number, add a Data figure block to this Page, choose the housing permits dataset (Source
          series {HUB_PERMITS_SERIES}) and select Latest approved release. The dataset holds the number of units for
          each month from January of the year before, and the total for this year. The number shown here is the built-in
          one.
        </p>
      ) : null}
      {block.data.sectionId === "precipitation" ? (
        <p className="block-preview-note">
          To change the public number, add a Data figure block to this Page, choose the precipitation dataset (Source
          series {HUB_PRECIPITATION_SERIES}) and select Latest approved release. The dataset holds the inches for each
          month from January of the year before, the total for this year, and the {HUB_NORMALS_TITLE} for each month as
          categories. The number shown here is the built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "temperature" ? (
        <p className="block-preview-note">
          To change the public number, add a Data figure block to this Page, choose the temperature dataset (Source
          series {HUB_TEMPERATURE_SERIES}) and select Latest approved release. The dataset holds the mean of each of the
          last 13 months or more, and the {HUB_NORMALS_TITLE} for each month as categories. The number shown here is the
          built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "familycare" ? (
        <p className="block-preview-note">
          To change the public number, add a Data figure block to this Page, choose the FamilyCare dataset (Source
          series {HUB_FAMILYCARE_SERIES}) and select Latest approved release. The dataset holds the number of people for
          each month from January, and the newest month in 5 eligibility categories. The number shown here is the
          built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "graduation" ? (
        <p className="block-preview-note">
          To change the public number, add a Data figure block to this Page, choose the graduation dataset (Source
          series {HUB_GRADUATION_SERIES}) and select Latest approved release. The dataset holds the state four-year rate
          of each class, and the newest class in 2 student groups. The number shown here is the built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "propertytax" ? (
        <p className="block-preview-note">
          To change the public number, add a Data figure block to this Page, choose the property tax dataset (Source
          series {HUB_PROPERTY_TAX_SERIES}) and select Latest approved release. The dataset holds the average bill for
          the newest year and the year before it, and can hold earlier years. The number shown here is the built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "medianincome" ? (
        <p className="block-preview-note">
          To change the public number, add a Data figure block to this Page, choose the household income dataset (Source
          series {HUB_INCOME_SERIES}) and select Latest approved release. The dataset holds the median income of New
          Jersey for the survey year and the year before, with the United States, New York and Pennsylvania as
          comparisons, each with its margin of error. All amounts are in dollars of the survey year. The number shown
          here is the built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "medianrent" ? (
        <p className="block-preview-note">
          To change the public number, add a Data figure block to this Page, choose the median rent dataset (Source
          series {HUB_RENT_SERIES}) and select Latest approved release. The dataset holds the median rent of New Jersey
          for one survey year, with the United States, New York and Pennsylvania as comparisons, each with its margin of
          error. The number shown here is the built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "snap" ? (
        <p className="block-preview-note">
          To change the public number, add a Data figure block to this Page, choose the SNAP dataset (Source series{" "}
          {HUB_SNAP_SERIES}) and select Latest approved release. The dataset holds the number of people for each month
          from January of the year before. The federal policy dates under the chart stay as they are. The number shown
          here is the built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "unemployment" ? (
        <p className="block-preview-note">
          To change the public rate, add a Data figure block to this Page, choose the unemployment dataset (Source
          series {HUB_UNEMPLOYMENT_SERIES}, with the U.S. rate from series {HUB_UNEMPLOYMENT_US_SERIES}) and select
          Latest approved release. The dataset holds one rate for each of the last 61 months or more. The rate shown
          here is the built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "uninsured" ? (
        <p className="block-preview-note">
          To change the public rate, add a Data figure block to this Page, choose the uninsured dataset (Source series{" "}
          {HUB_UNINSURED_SERIES}) and select Latest approved release. The dataset holds the rate of New Jersey for one
          survey year, with the United States as a comparison and 2 age groups as categories, each with its margin of
          error. The rate shown here is the built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "schoolabsence" ? (
        <p className="block-preview-note">
          To change the public rate, add a Data figure block to this Page, choose the chronic absence dataset (Source
          series {HUB_ABSENCE_SERIES}) and select Latest approved release. The dataset holds the statewide rate of each
          school year from 2024–25 and the 13 grades of the newest year as categories. The rate shown here is the
          built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "statebudget" ? (
        <p className="block-preview-note">
          To change the public budget, add a Data figure block to this Page, choose the state budget dataset (Source
          series {HUB_BUDGET_SERIES}) and select Latest approved release. The dataset holds one enacted budget with 2
          lists of categories, the spending types and the departments. The budget shown here is the built-in one.
        </p>
      ) : null}
      {block.data.sectionId === "voterregistration" ? (
        <p className="block-preview-note">
          To change the public count, add a Data figure block to this Page, choose the voter registration dataset
          (Source series {HUB_VOTERS_SERIES}) and select Latest approved release. The dataset holds three dated reports,
          each with the 21 counties as categories. The count shown here is the built-in one.
        </p>
      ) : null}
      {editorFieldsForBlock("data_hub_section").map((field) => {
        const available =
          field.key === "sectionId"
            ? {
                ...field,
                options: field.options?.filter(
                  (option) => option.value === block.data.sectionId || !usedSections.includes(String(option.value)),
                ),
              }
            : field;
        const inherited = field.key === "heading" || field.key === "introduction";
        const defaultValue = inherited ? source[field.key as "heading" | "introduction"] : "";
        return (
          <FieldRenderer
            key={field.key}
            field={available}
            value={block.data[field.key] ?? ""}
            placeholder={inherited ? defaultValue : undefined}
            valueStatus={
              inherited
                ? String(block.data[field.key] ?? "").trim()
                  ? "Custom text"
                  : "Using compiled default"
                : undefined
            }
            resetLabel="Reset to default"
            onReset={
              inherited && block.data[field.key] ? () => onChange({ ...block.data, [field.key]: "" }, true) : undefined
            }
            fieldId={`block-${block.id}-field-${field.key}`}
            onChange={(value) => onChange({ ...block.data, [field.key]: value }, field.key === "sectionId")}
          />
        );
      })}
    </>
  );
}
