// The release tools in the jawn-ops repository work Boardwalk through a browser. They find each control by
// its role and its spoken name, and nothing in that repository runs when a name changes here. In v2.30.0 the
// account button got a new name and the release stopped on it. This file renders every control that the
// tools use and fails with the name of the tool. Change the tool first, so that it accepts both names,
// and then the name here. The list is a copy of what internal/njpbs/release_test_publish.mjs and
// scripts/access-browser.mjs look for: add a control here when one of them starts to use it.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router";
import App from "../src/App";
// The page loads these two files on demand. Loading them here keeps that time out of the waits below.
import "../src/components/ContentTab";
import "../src/components/EditorWorkspace";
import { lockedSurfaceMessage } from "../src/components/EditorWorkspacePresence";
import { PublishedVersionStatus } from "../src/components/PublishedVersionStatus";
import { InlineMessage } from "../src/components/ui/Primitives";
import { PublicContentStatusProvider } from "../src/context/PublicContentStatusContext";
import { buildRoutes } from "../src/routes/buildRoutes";
import { RouteErrorBoundary } from "../src/routes/RouteError";
import { ShellProvider, type ShellData } from "../src/routes/ShellContext";

vi.setConfig({ testTimeout: 30_000 });

const auth = vi.hoisted(() => ({
  state: { status: "signed-out" } as Record<string, unknown>,
  getIdToken: async () => "id-token",
  signIn: vi.fn(),
  signInWithEmail: vi.fn(),
  signOut: vi.fn(),
}));
const functionMocks = vi.hoisted(() => ({ cmsGetContent: vi.fn(), cmsGetPublicationStatus: vi.fn() }));
const staff = vi.hoisted(() => ({ docs: [] as unknown[] }));
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("../src/lib/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/functions")>()),
  ...functionMocks,
}));
vi.mock("firebase/firestore", async (importOriginal) => {
  const none = {
    exists: () => false,
    data: () => ({}),
    docs: [],
    size: 0,
    empty: true,
    forEach: () => {},
    metadata: { fromCache: false },
  };
  return {
    ...(await importOriginal<typeof import("firebase/firestore")>()),
    doc: () => ({}),
    getDoc: async () => none,
    getDocs: async () => none,
    onSnapshot: (_source: unknown, ...rest: unknown[]) => {
      const next = rest.find((part) => typeof part === "function") as (snapshot: unknown) => void;
      next({ ...none, docs: staff.docs });
      return () => {};
    },
    runTransaction: async (_db: unknown, update: (transaction: unknown) => unknown) =>
      update({ get: async () => none, set: vi.fn(), update: vi.fn(), delete: vi.fn() }),
    updateDoc: vi.fn(),
  };
});

const PUBLISH = "internal/njpbs/release_test_publish.mjs";
const ACCESS = "scripts/access-browser.mjs";

/**
 * The one control under the name that the tool uses. Playwright refuses a name that two controls share, so
 * a second one fails here as well.
 */
async function used(tool: string, role: string, name: string | RegExp): Promise<HTMLElement> {
  try {
    return await screen.findByRole(role, { name }, { timeout: 10_000 });
  } catch {
    const now = screen.queryAllByRole(role).map((element) => element.getAttribute("aria-label") ?? element.textContent);
    throw new Error(
      `jawn-ops (${tool}) finds this ${role} by its name ${JSON.stringify(String(name))}, and Boardwalk now shows ` +
        `${screen.queryAllByRole(role, { name }).length} of them. Change both: first the tool, so that it accepts both ` +
        `names, then this test. Names on the page now: ${now.join(" | ")}`,
    );
  }
}

const shell = {
  principal: { id: "admin", grants: [{ role: "admin" }] },
  user: { uid: "user", email: "admin@example.org", displayName: "Test User" },
  userDoc: { accessTier: "admin" },
  signOut: vi.fn(),
  getIdToken: async () => "id-token",
} as unknown as ShellData;

function open(path: string, document?: Record<string, unknown>) {
  auth.state = { status: "signed-in", user: shell.user, principal: shell.principal, userDoc: null };
  functionMocks.cmsGetContent.mockResolvedValue({
    success: true,
    found: Boolean(document),
    document: document ?? null,
  });
  render(
    <ShellProvider value={shell}>
      <RouterProvider router={createMemoryRouter(buildRoutes(), { initialEntries: [path] })} />
    </ShellProvider>,
  );
}

const post = (extra: Record<string, unknown>) => ({
  id: "post-1",
  type: "post",
  title: "Garden State update",
  tags: [],
  blocks: [],
  section: "news",
  version: 2,
  createdBy: "user",
  ...extra,
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  auth.state = { status: "signed-out" };
  staff.docs = [];
  vi.stubEnv("VITE_CMS_PREVIEW_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe("the names that the release tools use", () => {
  it("keeps the sign-in form", () => {
    render(<App />);
    for (const label of ["Email", "Password"])
      expect(
        screen.queryByLabelText(label),
        `jawn-ops ${PUBLISH} and ${ACCESS} fill the field "${label}"; change both`,
      ).not.toBeNull();
    const submit = screen.queryAllByRole("button", { name: "Sign in" }).filter((button) => button.closest("form"));
    expect(submit, `jawn-ops ${ACCESS} submits the form with the button "Sign in"; change both`).toHaveLength(1);
  });

  it("keeps the fields of a new Post and the account button", async () => {
    open("/content/post/+");
    await used(PUBLISH, "textbox", "Headline");
    await used(PUBLISH, "textbox", "Summary");
    for (const name of ["Search & sharing", "Advanced"]) {
      const section = await used(PUBLISH, "button", name);
      expect(section, `jawn-ops ${PUBLISH} reads aria-expanded on "${name}"`).toHaveAttribute("aria-expanded");
      if (section.getAttribute("aria-expanded") !== "true") fireEvent.click(section);
    }
    const area = (await used(PUBLISH, "combobox", "Area")) as HTMLSelectElement;
    expect(
      [...area.options].map((option) => option.label),
      `jawn-ops ${PUBLISH} selects "News" in Area`,
    ).toContain("News");
    await used(PUBLISH, "checkbox", "Hide from search engines");
    await used(PUBLISH, "textbox", "URL slug");
    await used(PUBLISH, "button", "Save draft");
    await used(`${PUBLISH}, ${ACCESS}`, "button", /, account menu$/);
  });

  it("keeps the actions of a draft", async () => {
    open("/content/post/post-1/edit", post({ status: "draft" }));
    await used(ACCESS, "button", "Preview");
    const publishing = await used(PUBLISH, "button", "Review & publish");
    expect(publishing, `jawn-ops ${PUBLISH} reads aria-expanded on "Review & publish"`).toHaveAttribute(
      "aria-expanded",
    );
    fireEvent.click(publishing);
    await used(PUBLISH, "button", "Publish");
    fireEvent.keyDown(document, { key: "Escape" });
    const more = await used(PUBLISH, "button", "More document actions");
    expect(more, `jawn-ops ${PUBLISH} reads aria-expanded on "More document actions"`).toHaveAttribute("aria-expanded");
    fireEvent.click(more);
    fireEvent.click(await used(PUBLISH, "button", "Delete"));
    await used(PUBLISH, "button", "Move to recycle bin");
  });

  it("keeps the removal of a published Post", async () => {
    open("/content/post/post-1/edit", post({ status: "published", liveSourceVersion: 2 }));
    fireEvent.click(await used(PUBLISH, "button", "More document actions"));
    fireEvent.click(await used(PUBLISH, "button", "Unpublish"));
    await used(PUBLISH, "button", "Confirm unpublish");
  });

  it("keeps the way back from the Recycle bin", async () => {
    open("/content/post/post-1/edit", post({ status: "archived" }));
    fireEvent.click(await used(PUBLISH, "button", "More document actions"));
    await used(PUBLISH, "button", "Restore to draft");
  });

  it("keeps the takeover of the account's own editor in another tab", async () => {
    render(
      <MemoryRouter>
        {lockedSurfaceMessage(
          { ownerId: "user", ownerName: "Test User", acquiredAtMs: 0 } as Parameters<typeof lockedSurfaceMessage>[0],
          { canTakeOver: true, displacedBy: null } as Parameters<typeof lockedSurfaceMessage>[1],
          { kind: "record", record: "post", id: "post-1" } as Parameters<typeof lockedSurfaceMessage>[2],
          { id: "user", name: "Test User" },
        )}
      </MemoryRouter>,
    );
    await used(PUBLISH, "button", "Take over editing");
  });

  it("keeps the Staff access page", async () => {
    staff.docs = [{ id: "user", data: () => ({ displayName: "Test User", email: "admin@example.org" }) }];
    open("/staff-access");
    await used(ACCESS, "table", "Staff access");
    // The tool takes the first heading, so the page may have two.
    expect(
      screen.queryAllByRole("heading", { name: "Staff access" }).length,
      `jawn-ops ${ACCESS} waits for the heading "Staff access"; change both`,
    ).toBeGreaterThan(0);
  });

  it.each([
    ["failed", true, false, "The saved copy was not published. Retry publication."],
    ["failed", false, false, "Removal did not complete. Retry removal."],
    ["failed", true, true, "The public update could not be confirmed. Check again"],
    ["failed", false, true, "Public removal could not be confirmed. Check again"],
  ])(
    "keeps the words for a publication that ended %s (public %s, check %s)",
    async (queueStatus, publiclyVisible, recheck, words) => {
      functionMocks.cmsGetPublicationStatus.mockResolvedValue({
        success: true,
        found: true,
        publication: {
          workingVersion: 12,
          contentVersion: 3,
          workingStatus: "draft",
          publishedSourceVersion: 10,
          publishedContentVersion: 2,
          publicSourceVersion: 8,
          publiclyVisible,
          publicUpdatePending: true,
          publicBuildQueueId: null,
          queueStatus,
          ...(recheck ? { recheckQueueId: "A".repeat(20) } : {}),
        },
      });
      render(
        <PublicContentStatusProvider getIdToken={async () => "id-token"}>
          <PublishedVersionStatus
            collection="cmsPosts"
            documentId="post-1"
            workingVersion={12}
            canRetry
            canRetryWithdrawal
            detailsOnly
            alertsOnly
            watchPublicReceipts={false}
          />
        </PublicContentStatusProvider>,
      );
      await waitFor(() =>
        expect(
          document.body,
          `jawn-ops ${PUBLISH} reads these words to end a failed publish; change both`,
        ).toHaveTextContent(words),
      );
    },
  );

  it("keeps the marks of an error that Boardwalk shows", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(<InlineMessage tone="error">The action failed.</InlineMessage>);
    expect(
      container.querySelector(".inline-message-error"),
      `jawn-ops ${PUBLISH} finds errors by this class`,
    ).not.toBeNull();
    const Broken = () => {
      throw new Error("surface exploded");
    };
    render(
      <RouterProvider
        router={createMemoryRouter([{ path: "/", element: <Broken />, errorElement: <RouteErrorBoundary /> }])}
      />,
    );
    expect(await screen.findByText(/surface exploded/)).toBeVisible();
    expect(
      document.querySelector(".route-error-panel"),
      `jawn-ops ${PUBLISH} finds a broken page by this class`,
    ).not.toBeNull();
    vi.restoreAllMocks();
  });
});
