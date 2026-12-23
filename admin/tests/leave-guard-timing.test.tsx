import { useEffect, useLayoutEffect, useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, it, vi } from "vitest";
import { SettingsWorkspace, useSettingsDirty } from "../src/components/SettingsWorkspace";
import { ExitGuardProvider, useRegisterExitGuard, useExitGuard } from "../src/routes/ExitGuard";

// A person can click as soon as changed work shows. Each test acts in that same step, before any later
// React work can run. PluginsRoute.test.tsx covers the guard that dialogs use.

/** Shows "Changed" once `change` settles, as a form does when its answer arrives. */
function useArrival(change: Promise<void>) {
  const [changed, setChanged] = useState(false);
  useEffect(() => void change.then(() => setChanged(true)), [change]);
  // React does later work in the same step only while it has time left, so spend more than its 5 ms.
  useLayoutEffect(() => {
    for (const end = performance.now() + 10; changed && performance.now() < end;);
  }, [changed]);
  return changed;
}

async function whenChangedShows(start: () => void, action: () => void) {
  const acted = new Promise<void>((resolve) => {
    const watch = new MutationObserver(() => {
      if (!screen.queryByText("Changed")) return;
      watch.disconnect();
      action();
      resolve();
    });
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  start();
  await waitFor(() => acted);
}

function arrival() {
  let start = () => {};
  const change = new Promise<void>((resolve) => { start = resolve; });
  return { change, start: () => start() };
}

it("asks before leaving settings from the moment a change shows", async () => {
  const { change, start } = arrival();
  function Form() {
    const changed = useArrival(change);
    useSettingsDirty(changed);
    return <p>{changed ? "Changed" : "Saved"}</p>;
  }
  const router = createMemoryRouter([
    { path: "/admin/settings", element: <SettingsWorkspace sections={[{ id: "form", label: "Form", group: "Workspace", content: <Form /> }]} /> },
    { path: "/admin/content", element: <p>Content</p> },
  ], { initialEntries: ["/admin/settings"] });
  render(<RouterProvider router={router} />);
  await screen.findByText("Saved");
  await whenChangedShows(start, () => void router.navigate("/admin/content"));
  expect(await screen.findByRole("button", { name: "Keep editing" })).toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/admin/settings");
});

it("asks before signing out from the moment a change shows", async () => {
  const { change, start } = arrival();
  const signOut = vi.fn();
  let requestExit: (proceed: () => void) => void = () => {};
  function Form() {
    const changed = useArrival(change);
    requestExit = useExitGuard();
    const [clean] = useState(() => () => false);
    const [unsaved] = useState(() => () => true);
    useRegisterExitGuard({ saving: false, hasUnsavedWork: changed ? unsaved : clean });
    return <p>{changed ? "Changed" : "Saved"}</p>;
  }
  render(<ExitGuardProvider><Form /></ExitGuardProvider>);
  await screen.findByText("Saved");
  await whenChangedShows(start, () => requestExit(signOut));
  expect(await screen.findByRole("button", { name: "Keep editing" })).toBeInTheDocument();
  expect(signOut).not.toHaveBeenCalled();
});
