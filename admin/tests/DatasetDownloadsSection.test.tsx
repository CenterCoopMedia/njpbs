import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { DatasetDownloads } from "../src/components/DatasetDownloads";
import type { DatasetApi } from "../src/lib/datasets";
import type { DatasetRecord } from "../../packages/content-core/src/datasets";
import feed from "../../tests/fixtures/plugins/electricity-feed.json";

const release = vi.fn();
const writeText = vi.fn();
const reuse = (patch: object) => ({ release: { ...feed.data, reuse: { ...feed.data.reuse, ...patch } } });
const show = (patch: Partial<DatasetRecord> = {}) => {
  render(<DatasetDownloads api={{ release } as unknown as DatasetApi}
    record={{ id: "rates", approvedReleaseId: "release-1", archived: false, ...patch } as DatasetRecord} />);
  // jsdom fires toggle when the section opens.
  screen.getByText("Public downloads").closest("details")!.open = true;
};
beforeEach(() => {
  release.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
});

it("shows and copies both addresses of an approved release that allows downloads", async () => {
  release.mockResolvedValue(reuse({ exports: "allowed", license: "Public domain" }));
  show();
  const csv = "https://njpbs.org/api/v1/datasets/rates/latest.csv";
  expect(await screen.findByRole("link", { name: /latest\.csv/ })).toHaveAttribute("href", csv);
  expect(screen.getByRole("link", { name: /latest\.json/ })).toBeInTheDocument();
  expect(release).toHaveBeenCalledExactlyOnceWith("rates", "release-1");
  fireEvent.click(screen.getByRole("button", { name: "Copy CSV address" }));
  expect(await screen.findByText("CSV address copied.")).toBeInTheDocument();
  expect(writeText).toHaveBeenCalledWith(csv);
});

it.each([
  [{ exports: "unknown", license: "" }, "set Export rights to allowed and fill in Public download license"],
  [{ exports: "allowed", license: " " }, "To offer one, fill in Public download license, then"],
  [{ exports: "denied", license: "Public domain" }, "To offer one, set Export rights to allowed, then"],
])("names what the approved release is missing (%o)", async (patch, words) => {
  release.mockResolvedValue(reuse(patch));
  show();
  expect(await screen.findByText(new RegExp(words))).toBeInTheDocument();
  expect(screen.queryByRole("link")).toBeNull();
});

it("reads nothing for an unapproved or archived dataset", () => {
  show({ approvedReleaseId: null });
  expect(screen.getByText(/has no approved release/)).toBeInTheDocument();
  cleanup();
  show({ archived: true });
  expect(screen.getByText(/An archived dataset has no public download/)).toBeInTheDocument();
  expect(release).not.toHaveBeenCalled();
});

it("lets staff try again after a failed read", async () => {
  release.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(reuse({ exports: "allowed", license: "Public domain" }));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getAllByRole("link")).toHaveLength(2));
});
