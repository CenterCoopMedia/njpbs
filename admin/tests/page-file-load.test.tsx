import { Suspense } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router";
import { lazyPage, PageFileBoundary, PageFileMessage } from "../src/components/PageFileRecovery";
import { loadPageFile, PageFileLoadError, pageReload, reloadOncePerBuild } from "../src/lib/page-file-load";
import { adminPerf } from "../src/lib/perf-receipts";
import { RouteErrorBoundary } from "../src/routes/RouteError";

// jsdom cannot fetch ES modules over HTTP, so the deployment is a file list and a request for a
// file outside it rejects the way Chromium rejects a dynamic import of a removed file.
function deployment(files: string[]) {
  return (file: string) => files.includes(file)
    ? Promise.resolve({ default: () => <p>Loaded {file}</p> })
    : Promise.reject(new TypeError(`Failed to fetch dynamically imported module: https://cms.example/assets/${file}`));
}

let build = "b2";
let reload: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {
  sessionStorage.clear();
  build = "b2";
  const receipt = adminPerf.receipt.bind(adminPerf);
  vi.spyOn(adminPerf, "receipt").mockImplementation(() => ({ ...receipt(), build }));
  reload = vi.fn<() => void>();
  vi.spyOn(pageReload, "now").mockImplementation(reload);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

// Build b1 spent its reload earlier in this tab. The tab now runs b2, and the release of b3
// removed b2's page files.
function spentOnOldBuild() {
  sessionStorage.setItem("njpbs:page-file-reload:b1:https://cms.example/assets/QueueRoute-b1.js", "1");
  sessionStorage.setItem("njpbs:page-file-reload:b1:https://cms.example/assets/DatasetLibraryDialog-b1.js", "1");
}

describe("page file recovery", () => {
  it("reloads a route once on a new build after an attempt stored by an old one", async () => {
    spentOnOldBuild();
    const serve = deployment(["QueueRoute-b3.js"]);
    const route = () => createMemoryRouter([{
      path: "/",
      errorElement: <RouteErrorBoundary />,
      lazy: async () => ({ Component: (await loadPageFile(() => serve("QueueRoute-b2.js"))).default }),
    }]);

    render(<RouterProvider router={route()} />);
    expect(await screen.findByRole("heading", { name: "Boardwalk was updated" })).toBeVisible();
    expect(reload).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem("njpbs:page-file-reload:b2:https://cms.example/assets/QueueRoute-b2.js")).toBe("1");

    // The reload came back on the same build (a cached page): show the message, do not loop.
    cleanup();
    render(<RouterProvider router={route()} />);
    expect(await screen.findByRole("button", { name: "Reload the page" })).toBeVisible();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("reloads an in-page surface once per build through its boundary", async () => {
    spentOnOldBuild();
    const serve = deployment([]);
    const surface = () => {
      const Panel = lazyPage(() => serve("DatasetLibraryDialog-b2.js"));
      return <PageFileBoundary automaticReload fallback={error => <PageFileMessage error={error} />}>
        <Suspense fallback={<p>Loading</p>}><Panel /></Suspense>
      </PageFileBoundary>;
    };

    render(surface());
    expect(await screen.findByRole("alert")).toHaveTextContent("Boardwalk was updated while this page was open.");
    expect(reload).toHaveBeenCalledOnce();

    cleanup();
    render(surface());
    expect(await screen.findByRole("button", { name: "Reload page" })).toBeEnabled();
    expect(reload).toHaveBeenCalledOnce();

    // A different missing file in the same build has its own attempt, so a network failure on
    // one file cannot spend the reload a release needs for another.
    cleanup();
    const Other = lazyPage(() => serve("MediaRecycleBin-b2.js"));
    render(<PageFileBoundary automaticReload fallback={error => <PageFileMessage error={error} />}>
      <Suspense fallback={null}><Other /></Suspense>
    </PageFileBoundary>);
    await screen.findByRole("alert");
    expect(reload).toHaveBeenCalledTimes(2);

    // The next release gives the newly loaded build its own attempt.
    build = "b3";
    cleanup();
    render(surface());
    await screen.findByRole("alert");
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it("leaves the reload to the person when the boundary holds it", async () => {
    const Panel = lazyPage(() => deployment([])("MediaSecondaryRoutes-b2.js"));
    render(<PageFileBoundary automaticReload={false} fallback={error => <PageFileMessage error={error} reloadHeld="Finish the upload first." />}>
      <Suspense fallback={null}><Panel /></Suspense>
    </PageFileBoundary>);
    expect(await screen.findByRole("alert")).toHaveTextContent("Finish the upload first.");
    expect(screen.getByRole("button", { name: "Reload page" })).toBeDisabled();
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it("passes other errors to the next boundary", async () => {
    function Boom(): React.ReactElement {
      throw new Error("surface exploded");
    }
    const router = createMemoryRouter([{
      path: "/",
      errorElement: <RouteErrorBoundary />,
      element: <PageFileBoundary automaticReload fallback={() => <p>wrong boundary</p>}><Boom /></PageFileBoundary>,
    }]);
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("surface exploded")).toBeVisible();
    expect(reload).not.toHaveBeenCalled();
  });

  it("recognizes each browser's missing-file error and nothing else", async () => {
    const missing = async (error: unknown) => (await loadPageFile(() => Promise.reject(error)).catch(caught => caught)) as PageFileLoadError;
    expect((await missing(new TypeError("error loading dynamically imported module: https://x/a.js"))).missingAfterRelease).toBe(true);
    expect((await missing(new TypeError("Failed to fetch dynamically imported module: https://x/a.js"))).missingAfterRelease).toBe(true);
    expect((await missing(new TypeError("Importing a module script failed."))).missingAfterRelease).toBe(true);
    expect((await missing(new Error("Unable to preload CSS for /assets/WhatsNew-x1.css"))).missingAfterRelease).toBe(true);
    const other = await missing(new TypeError("Cannot read properties of undefined"));
    expect(other).toBeInstanceOf(PageFileLoadError);
    expect(other.missingAfterRelease).toBe(false);
    expect(reloadOncePerBuild(other)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not reload when the attempt cannot be recorded", async () => {
    const error = await loadPageFile(() => deployment([])("a.js")).catch(caught => caught);
    expect(reloadOncePerBuild(error, reload, null)).toBe(false);
    const full = { getItem: () => null, setItem: () => { throw new DOMException("full", "QuotaExceededError"); } };
    expect(reloadOncePerBuild(error, reload, full)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  describe("in the first seconds after a deploy", () => {
    const file = `${window.location.origin}/assets/QueueRoute-b3.js`;
    const missing = (name: string) => new TypeError(`Failed to fetch dynamically imported module: ${name}`);
    const answers = (...statuses: (number | "offline")[]) => {
      const fetcher = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(async () => {
        const status = statuses.length > 1 ? statuses.shift()! : statuses[0];
        if (status === "offline") throw new TypeError("Failed to fetch");
        return new Response(null, { status });
      });
      vi.stubGlobal("fetch", fetcher);
      return fetcher;
    };
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

    it("waits for the file and then opens the part without a reload", async () => {
      const fetcher = answers(404, 404, 200);
      const load = vi.fn<() => Promise<string>>().mockRejectedValueOnce(missing(file)).mockResolvedValue("queue");
      const loaded = loadPageFile(load);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await loaded).toBe("queue");
      expect(load).toHaveBeenCalledTimes(2);
      expect(fetcher.mock.calls.map(([url, init]) => [String(url), init.method, init.cache])).toEqual(
        Array(3).fill([file, "HEAD", "no-store"]));
    });

    it("gives the reload error when the file never comes", async () => {
      const fetcher = answers(404);
      const load = vi.fn(() => Promise.reject(missing(file)));
      const failed = loadPageFile(load).catch(error => error);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await failed).toMatchObject({ missingAfterRelease: true });
      expect(load).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls.length).toBeLessThanOrEqual(10);
    });

    it("gives the reload error when the browser repeats its first answer", async () => {
      answers(200);
      const load = vi.fn(() => Promise.reject(missing(file)));
      expect(await loadPageFile(load).catch(error => error)).toMatchObject({ missingAfterRelease: true });
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("does not wait without a connection", async () => {
      const fetcher = answers("offline");
      const load = vi.fn(() => Promise.reject(missing(file)));
      expect(await loadPageFile(load).catch(error => error)).toMatchObject({ missingAfterRelease: true });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(load).toHaveBeenCalledOnce();
    });

    it("stops a request that hangs at the end of the wait", async () => {
      const deadline = vi.spyOn(AbortSignal, "timeout").mockImplementation((time) => {
        const stop = new AbortController();
        setTimeout(() => stop.abort(), time);
        return stop.signal;
      });
      vi.stubGlobal("fetch", (_url: URL, init: RequestInit) => new Promise((_done, fail) => {
        init.signal!.addEventListener("abort", () => fail(new DOMException("late", "TimeoutError")));
      }));
      const failed = loadPageFile(() => Promise.reject(missing(file))).catch(error => error);
      await vi.advanceTimersByTimeAsync(8_000);
      expect(await failed).toMatchObject({ missingAfterRelease: true });
      expect(deadline).toHaveBeenCalledExactlyOnceWith(8_000);
    });

    it("asks no other origin, and opens no page without its styles", async () => {
      const fetcher = answers(200);
      const elsewhere = vi.fn(() => Promise.reject(missing("https://cms.example/assets/QueueRoute-b3.js")));
      expect(await loadPageFile(elsewhere).catch(error => error)).toBeInstanceOf(PageFileLoadError);
      expect(fetcher).not.toHaveBeenCalled();
      const styles = vi.fn(() => Promise.reject(new Error("Unable to preload CSS for /assets/WhatsNew-x1.css")));
      expect(await loadPageFile(styles).catch(error => error)).toBeInstanceOf(PageFileLoadError);
      expect(styles).toHaveBeenCalledOnce();
    });
  });
});
