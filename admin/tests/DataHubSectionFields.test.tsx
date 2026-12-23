import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DataHubSectionFields } from "../src/components/DataHubSectionFields";
import DataHubSectionPreview from "../src/components/DataHubSectionPreview";
import { createBlock } from "../src/lib/block-factory";
import { dataHubSectionSource } from "../src/lib/data-hub-section-source";
import { DATA_HUB_SECTIONS } from "../../packages/content-core/src/data-hub-composition";
import { DATA_HUB_FIGURES } from "../../packages/content-core/src/data-hub-reporting";
import { outlineSummary } from "../src/lib/content-outline";
afterEach(cleanup);

it("uses the reviewed section copy and figure values without copying them into a draft", () => {
  for (const id of Object.keys(DATA_HUB_SECTIONS) as (keyof typeof DATA_HUB_SECTIONS)[]) {
    expect(dataHubSectionSource(id).heading).toBeTruthy();
  }
  for (const id of Object.keys(DATA_HUB_FIGURES) as (keyof typeof DATA_HUB_FIGURES)[]) {
    const source = dataHubSectionSource(id);
    expect(source.introduction).toBeTruthy(); expect(source.display).toBeTruthy(); expect(source.period).toBeTruthy(); expect(source.checked).toBeTruthy();
  }
  expect(dataHubSectionSource("unemployment")).toMatchObject({ heading: "Unemployment rate", display: "4.1%", period: "November 2026", checked: "2026-12-17" });
  expect(dataHubSectionSource("featured").benchmarks).toEqual([
    { label: "Statewide net change", display: "−2,700 jobs", period: "November 2026 · seasonally adjusted" },
    { label: "Financial activities", display: "−2,300 jobs", period: "November 2026 · seasonally adjusted" },
  ]);
  const changed = vi.fn();
  function Fields() {
    const [block, setBlock] = useState({ ...createBlock("data_hub_section", "figure"), data: { sectionId: "unemployment", heading: "", introduction: "" } });
    return <DataHubSectionFields block={block} usedSections={["unemployment"]} onChange={data => { changed(data); setBlock({ ...block, data: data as typeof block.data }); }} />;
  }
  render(<Fields />);
  expect(screen.getByRole("textbox", { name: "Heading" })).toHaveValue("");
  expect(screen.getByRole("textbox", { name: "Heading" })).toHaveAttribute("placeholder", "Unemployment rate");
  expect(screen.getByRole("textbox", { name: "Introduction" })).toHaveAttribute("placeholder", "Share of the New Jersey labor force unemployed in November 2026, seasonally adjusted.");
  expect(changed).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox", { name: "Heading" }), { target: { value: "Employment context" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Heading" }), { target: { value: "" } });
  expect(screen.getByRole("textbox", { name: "Heading" })).toHaveValue("");
  fireEvent.change(screen.getByRole("textbox", { name: "Heading" }), { target: { value: "  " } });
  expect(screen.getAllByText("Using compiled default")).toHaveLength(2);
  fireEvent.change(screen.getByRole("textbox", { name: "Heading" }), { target: { value: "New context" } });
  fireEvent.click(screen.getByRole("button", { name: "Reset to default for Heading" }));
  expect(screen.getByRole("textbox", { name: "Heading" })).toHaveValue("");
  expect(screen.getByRole("textbox", { name: "Heading" })).toHaveAttribute("placeholder", "Unemployment rate");
  expect(changed).toHaveBeenLastCalledWith({ sectionId: "unemployment", heading: "", introduction: "" });
});

it("shows editors the minimum wage in force in New Jersey on the day they look", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2027-01-01T04:59:00Z"));
    expect(dataHubSectionSource("minimumwage")).toMatchObject({ display: "$15.92", period: "Effective Jan. 1–Dec. 31, 2026" });
    vi.setSystemTime(new Date("2027-01-01T05:00:00Z"));
    expect(dataHubSectionSource("minimumwage")).toMatchObject({ display: "$16.48", period: "Effective Jan. 1–Dec. 31, 2027" });
  } finally {
    vi.useRealTimers();
  }
});

it("tells editors how an approved minimum wage reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "wage"), data: { sectionId: "minimumwage", heading: "", introduction: "" } }} usedSections={["minimumwage"]} onChange={() => {}} />);
  expect(screen.getByText(/NJDOL-MINIMUM-WAGE-MOST-WORKERS/)).toHaveTextContent("becomes the current rate on its first day in New Jersey");
});

it("tells editors how an approved jobs release reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "jobs"), data: { sectionId: "industryjobs", heading: "", introduction: "" } }} usedSections={["industryjobs"]} onChange={() => {}} />);
  expect(screen.getByText(/NJDOL-NONFARM-JOBS-MONTHLY-CHANGE/)).toHaveTextContent("The release also updates the featured finding.");
});

it("tells editors how an approved inflation rate reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "prices"), data: { sectionId: "inflationmetro", heading: "", introduction: "" } }} usedSections={["inflationmetro"]} onChange={() => {}} />);
  expect(screen.getByText(/CUURS12ASA0/)).toHaveTextContent("the U.S. rate from series CUUR0000SA0");
});

it("tells editors how approved housing permits reach the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "housing"), data: { sectionId: "housingpermits", heading: "", introduction: "" } }} usedSections={["housingpermits"]} onChange={() => {}} />);
  expect(screen.getByText(/NJBPPRIV/)).toHaveTextContent("the total for this year");
});

it("tells editors how approved precipitation reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "rain"), data: { sectionId: "precipitation", heading: "", introduction: "" } }} usedSections={["precipitation"]} onChange={() => {}} />);
  expect(screen.getByText(/RUTGERS-NCLIMDIV-PCPN-NJ00/)).toHaveTextContent("the 1991–2020 normal for each month as categories");
});

it("tells editors how an approved temperature reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "warmth"), data: { sectionId: "temperature", heading: "", introduction: "" } }} usedSections={["temperature"]} onChange={() => {}} />);
  expect(screen.getByText(/RUTGERS-NCLIMDIV-AVGT-NJ00/)).toHaveTextContent("the mean of each of the last 13 months or more");
});

it("tells editors how approved FamilyCare enrollment reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "care"), data: { sectionId: "familycare", heading: "", introduction: "" } }} usedSections={["familycare"]} onChange={() => {}} />);
  expect(screen.getByText(/NJDMAHS-FAMILYCARE-ENROLLMENT/)).toHaveTextContent("the newest month in 5 eligibility categories");
});

it("tells editors how an approved graduation rate reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "schools"), data: { sectionId: "graduation", heading: "", introduction: "" } }} usedSections={["graduation"]} onChange={() => {}} />);
  expect(screen.getByText(/NJDOE-GRADUATION-4YEAR-STATE/)).toHaveTextContent("the newest class in 2 student groups");
});

it("tells editors how an approved household income reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "work"), data: { sectionId: "medianincome", heading: "", introduction: "" } }} usedSections={["medianincome"]} onChange={() => {}} />);
  expect(screen.getByText(/ACS1-B19013_001E-NJ/)).toHaveTextContent("All amounts are in dollars of the survey year");
});

it("tells editors how an approved chronic absence rate reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "schools"), data: { sectionId: "schoolabsence", heading: "", introduction: "" } }} usedSections={["schoolabsence"]} onChange={() => {}} />);
  expect(screen.getByText(/NJDOE-CHRONIC-ABSENCE-K12-STATE/)).toHaveTextContent("13 grades");
});

it("tells editors how an approved state budget reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "budget"), data: { sectionId: "statebudget", heading: "", introduction: "" } }} usedSections={["statebudget"]} onChange={() => {}} />);
  expect(screen.getByText(/NJOLS-APPROPRIATIONS-ACT-STATE-FUNDS/)).toHaveTextContent("2 lists of categories");
});

it("tells editors how an approved voter registration count reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "voters"), data: { sectionId: "voterregistration", heading: "", introduction: "" } }} usedSections={["voterregistration"]} onChange={() => {}} />);
  expect(screen.getByText(/NJDOS-REGISTERED-VOTERS/)).toHaveTextContent("21 counties as categories");
});

it("tells editors how an approved uninsured rate reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "health"), data: { sectionId: "uninsured", heading: "", introduction: "" } }} usedSections={["uninsured"]} onChange={() => {}} />);
  expect(screen.getByText(/ACS1-S2701_C05_001E-NJ/)).toHaveTextContent("2 age groups as categories");
});

it("tells editors how an approved median rent reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "bills"), data: { sectionId: "medianrent", heading: "", introduction: "" } }} usedSections={["medianrent"]} onChange={() => {}} />);
  expect(screen.getByText(/ACS1-B25064_001E-NJ/)).toHaveTextContent("each with its margin of error");
});

it("tells editors how an approved property tax bill reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "bills"), data: { sectionId: "propertytax", heading: "", introduction: "" } }} usedSections={["propertytax"]} onChange={() => {}} />);
  expect(screen.getByText(/NJDCA-AVERAGE-RESIDENTIAL-TAX-BILL/)).toHaveTextContent("the newest year and the year before it");
});

it("tells editors how an approved SNAP count reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "benefits"), data: { sectionId: "snap", heading: "", introduction: "" } }} usedSections={["snap"]} onChange={() => {}} />);
  expect(screen.getByText(/NJDFD-SNAP-PERSONS/)).toHaveTextContent("from January of the year before");
});

it("tells editors how an approved unemployment rate reaches the Data Hub", () => {
  render(<DataHubSectionFields block={{ ...createBlock("data_hub_section", "jobs"), data: { sectionId: "unemployment", heading: "", introduction: "" } }} usedSections={["unemployment"]} onChange={() => {}} />);
  expect(screen.getByText(/LASST340000000000003/)).toHaveTextContent("one rate for each of the last 61 months or more");
});

it("inherits compiled heading and introduction for whitespace-only overrides", () => {
  render(<DataHubSectionPreview level={2} data={{ sectionId: "unemployment", heading: "  ", introduction: "\n " }} />);
  expect(outlineSummary({ ...createBlock("data_hub_section", "blank"), data: { sectionId: "unemployment", heading: "  ", introduction: "" } })).toBe("Unemployment");
  expect(screen.getByRole("heading", { name: "Unemployment rate" })).toBeInTheDocument();
  expect(screen.getByText("Share of the New Jersey labor force unemployed in November 2026, seasonally adjusted.")).toBeInTheDocument();
});

it("previews staff text beside compiled values as inert text", () => {
  const { container } = render(<DataHubSectionPreview level={2} data={{ sectionId: "unemployment", heading: "<img src=x onerror=alert(1)>", introduction: "Staff context" }} />);
  expect(screen.getByRole("heading", { name: "<img src=x onerror=alert(1)>" })).toBeInTheDocument();
  expect(screen.getByText("Staff context")).toBeInTheDocument();
  expect(screen.getByText("4.1%")).toBeInTheDocument();
  expect(screen.getByText(/November 2026/)).toBeInTheDocument();
  expect(container.querySelector("img")).toBeNull();
});
