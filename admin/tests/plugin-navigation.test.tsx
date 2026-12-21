import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useContext } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NavigationPreferences } from "../src/components/NavigationPreferences";
import { NAV_DESTINATIONS } from "../src/lib/nav-destinations";
import { parseNavigationPreferences, resolveNavigation, storedFromResolved } from "../src/lib/navigation-preferences";
import { PluginMenuContext, pluginNavDestinations } from "../src/lib/plugin-navigation";
import { ShellLayout } from "../src/routes/ShellLayout";
import { ShellProvider, type ShellData } from "../src/routes/ShellContext";

const screens = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/plugins", () => ({ pluginApi: () => ({ screens }) }));

const PRICES = { id: "prices", name: "Electricity prices", screens: [{ id: "editor", title: "Price data", entry: "screen/index.html", icon: "file" }] };
const DESK = { id: "desk", name: "Desk tools", screens: [{ id: "one", title: "First", entry: "a.html", icon: "folder" }, { id: "two", title: "Second", entry: "b.html", icon: "link" }] };
const getIdToken = async () => "fixture";

function data(role: string, id = role, navigation?: unknown): ShellData {
  return { principal: { id, grants: [{ role }] }, user: { uid: id, email: "staff@example.org", displayName: "Staff Member" },
    userDoc: { role: null, preferences: { navigation } }, signOut: vi.fn(), getIdToken } as unknown as ShellData;
}
function Page() {
  return <p>Menu holds {useContext(PluginMenuContext).length}</p>;
}
function open(shell: ShellData, path = "/") {
  const handle = { title: "Page", description: "" };
  const router = createMemoryRouter([{ path: "/", element: <ShellLayout />, children: [{ index: true, element: <Page />, handle }, { path: "*", element: <Page />, handle }] }],
    { initialEntries: [path] });
  render(<ShellProvider value={shell}><RouterProvider router={router} /></ShellProvider>);
  return router;
}
const rail = () => within(screen.getByRole("navigation", { name: "Primary" }));
const labels = () => rail().getAllByRole("link").map((link) => link.textContent?.trim());

describe("plugin screens in the menu", () => {
  beforeEach(() => {
    localStorage.clear();
    screens.mockReset().mockResolvedValue([PRICES]);
  });

  it.each(["super_admin", "staff"])("lists what the server allows a %s, last, and opens it", async (role) => {
    const router = open(data(role));
    const link = await rail().findByRole("link", { name: "Electricity prices" });
    expect(labels().at(-1)).toBe("Electricity prices");
    fireEvent.click(link);
    expect(router.state.location.pathname).toBe("/plugins/prices/editor");
    expect(await screen.findByText("Menu holds 1")).toBeInTheDocument();
    expect(link).toHaveAttribute("aria-current", "page");
    expect(rail().queryByRole("link", { name: "Plugins" })?.getAttribute("aria-current") ?? null).toBeNull();
  });

  it("shows nothing when no plugin is on for this person or the list cannot be read", async () => {
    screens.mockResolvedValue([]);
    open(data("staff"));
    await waitFor(() => expect(screens).toHaveBeenCalled());
    expect(rail().queryByText("Plugins")).toBeNull();
    cleanup();
    screens.mockRejectedValue(new Error("offline"));
    open(data("staff"));
    await waitFor(() => expect(screens).toHaveBeenCalledTimes(2));
    expect(rail().queryByText("Electricity prices")).toBeNull();
  });

  it("draws the last list at once, for the same person only, and drops a plugin that was turned off", async () => {
    open(data("editor", "one"));
    await rail().findByRole("link", { name: "Electricity prices" });
    cleanup();
    let answer: (value: unknown) => void = () => {};
    screens.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    open(data("editor", "two"));
    expect(rail().queryByRole("link", { name: "Electricity prices" })).toBeNull();
    cleanup();
    open(data("editor", "one"));
    expect(rail().getByRole("link", { name: "Electricity prices" })).toBeInTheDocument();
    await act(async () => answer([]));
    expect(rail().queryByRole("link", { name: "Electricity prices" })).toBeNull();
  });

  it("reads the list again after someone leaves the Plugins page", async () => {
    screens.mockResolvedValue([]);
    const router = open(data("super_admin"), "/plugins");
    expect(screens).not.toHaveBeenCalled();
    screens.mockResolvedValue([PRICES]);
    await act(() => router.navigate("/"));
    expect(await rail().findByRole("link", { name: "Electricity prices" })).toBeInTheDocument();
  });

  it("follows the person's own order and hidden choices", async () => {
    screens.mockResolvedValue([PRICES, DESK]);
    open(data("super_admin", "sa", { version: 4, order: ["plugin:desk", "home"], hidden: ["plugin:prices"], custom: [] }));
    await rail().findByRole("link", { name: "Desk tools" });
    expect(labels()[0]).toBe("Desk tools");
    expect(rail().queryByRole("link", { name: "Electricity prices" })).toBeNull();
    fireEvent.click(rail().getByRole("button", { name: "Show Desk tools actions" }));
    expect(rail().getByRole("link", { name: "Second" })).toHaveAttribute("href", "/plugins/desk/two");
  });

  it("adds a late plugin to an unsaved rail draft and keeps the draft", async () => {
    const save = vi.fn();
    const panel = (plugins: unknown[]) => (
      <NavigationPreferences stored={null} onSave={save} onReset={vi.fn()} eligible={[
        ...NAV_DESTINATIONS.filter((item) => ["home", "reports", "resources"].includes(item.id)), ...pluginNavDestinations(plugins as never)]} />
    );
    const view = render(panel([]));
    const order = () => within(screen.getByRole("list", { name: "Your rail order" }));
    fireEvent.click(order().getByRole("button", { name: "Hide: Reports" }));
    view.rerender(panel([PRICES]));
    expect(await order().findByText("Electricity prices")).toBeInTheDocument();
    expect(order().getByRole("button", { name: "Show: Reports" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save rail" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      order: ["home", "resources", "reports", "plugin:prices"], hidden: ["reports"] })));
    view.rerender(panel([]));
    await waitFor(() => expect(order().queryByText("Electricity prices")).toBeNull());
  });

  it("keeps a plugin's saved place while the plugin is off", () => {
    const stored = parseNavigationPreferences({ version: 4, order: ["plugin:desk", "home"], hidden: ["plugin:desk"], custom: [] });
    const home = NAV_DESTINATIONS.filter((item) => item.id === "home");
    const saved = storedFromResolved(resolveNavigation(stored, home), stored, NAV_DESTINATIONS);
    expect(saved).toMatchObject({ order: ["plugin:desk", "home"], hidden: ["plugin:desk"] });
    expect(resolveNavigation(saved, [...home, ...pluginNavDestinations([DESK] as never)]).map((row) => [row.destination.id, row.hidden]))
      .toEqual([["plugin:desk", true], ["home", false]]);
  });
});
