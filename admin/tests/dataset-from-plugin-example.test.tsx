import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import ConnectedDatasetLibrary from "../src/components/DatasetLibraryDialog";
import type { Principal } from "../../packages/content-core/src/rbac";
import templateFeed from "../../tests/fixtures/plugins/electricity-feed.json";

const publisher: Principal = { id: "pu", grants: [{ role: "editor", tier: "publisher" }] };
const mocks = vi.hoisted(() => ({ post: vi.fn(), getIdToken: async () => "token" }));
vi.mock("../src/lib/functions", async (original) => ({ ...(await original<object>()), postFunction: mocks.post }));
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => ({ getIdToken: mocks.getIdToken }) }));

const actions = () => mocks.post.mock.calls.map(([, , body]) => body.action);
function open() {
  const router = createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&samplePlugin=data-hub&sampleDataset=rates"],
  });
  render(<RouterProvider router={router} />);
  return router;
}
beforeEach(() => {
  mocks.post.mockReset();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});

it("fills in a new dataset from the plugin's example and stores nothing until staff save it", async () => {
  mocks.post.mockImplementation(async (_name, _token, body) => body.action === "datasetSample"
    ? { sample: { title: "Electricity rates", release: templateFeed.data } }
    : { dataset: { id: "new-dataset", title: body.title, workingRelease: body.release, version: 1, state: "draft", archived: false, canEdit: true } });
  const router = open();
  expect(await screen.findByDisplayValue("Electricity rates")).toBeVisible();
  expect(screen.getByText(/Nothing is saved yet\. Check every value against its source/)).toBeVisible();
  expect(mocks.post.mock.calls[0][2]).toEqual({ action: "datasetSample", pluginId: "data-hub", datasetKey: "rates" });
  expect(actions()).toEqual(["datasetSample"]);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(router.state.location.search).toBe("?panel=datasets&dataset=new-dataset"));
  expect(mocks.post.mock.calls[1][2]).toMatchObject({ action: "save", title: "Electricity rates", release: templateFeed.data });
  expect(actions()).toEqual(["datasetSample", "save"]);
});

it("shows why an example cannot be used and reads it again on request", async () => {
  mocks.post.mockImplementation(async () => { throw new Error("The plugin's example could not be used."); });
  open();
  expect(await screen.findByText("The plugin's example could not be used.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(actions()).toEqual(["datasetSample", "datasetSample"]));
});
