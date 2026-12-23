// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: mocks.spawn,
}));
// CI installs the site packages only. The renderer image also has the packages of the repository
// root, and the sandbox requires both folders, so this test names a folder that is always there.
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const { resolve } = await import("node:path");
  const root = resolve("../node_modules");
  return {
    ...actual,
    realpath: (file: string) => actual.realpath(file === root ? resolve("node_modules") : file),
  };
});
import { waitingRenderer } from "../scripts/cms-preview-cloud-jobs";
import { buildPrivatePreview } from "../scripts/process-cms-preview";

const rendererSha = "a".repeat(40);
let directory: string;
let children: ReturnType<typeof child>[];

/** Stands in for the sandbox: it renders after it reads the settings of a preview. */
function child(args: string[], env: Record<string, string>) {
  const host = (mount: string) => args[args.indexOf(mount) - 1];
  const process = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    ref: vi.fn(),
    unref: vi.fn(),
    kill: vi.fn(() => process.emit("close", null)),
  });
  const input = host("/preview/input.json");
  const settings = text(process.stdin).then(async (value) => {
    const content = await readFile(input, "utf8");
    if (content === "fails") return process.emit("close", 1);
    await writeFile(path.join(host("/preview/dist"), "index.html"), content);
    process.emit("close", 0);
    return value;
  });
  return { process, env, input, settings };
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "waiting-renderer-"));
  children = [];
  mocks.spawn
    .mockReset()
    .mockImplementation((_file: string, args: string[], options: { env: Record<string, string> }) => {
      children.push(child(args, options.env));
      return children.at(-1)!.process;
    });
});
afterEach(() => rm(directory, { recursive: true, force: true }));

async function preview(name: string, take?: Parameters<typeof buildPrivatePreview>[2]) {
  const render = path.join(directory, name, "render");
  await mkdir(render, { recursive: true, mode: 0o700 });
  const input = path.join(directory, name, "input.json");
  await writeFile(input, name);
  const output = path.join(render, "dist");
  await buildPrivatePreview(
    {
      CMS_OFFLINE_BUILD: "1",
      CMS_PREVIEW_RENDERER_SHA: rendererSha,
      CMS_PREVIEW_INPUT_PATH: input,
      CMS_PREVIEW_PAGE_ID: name,
    },
    output,
    take,
  );
  return readFile(path.join(output, "index.html"), "utf8");
}

it("starts a process with no content and no preview identity, and gives it to one preview only", async () => {
  const renderer = waitingRenderer(directory, rendererSha);
  renderer.prepare();
  renderer.prepare();
  await vi.waitFor(() => expect(children).toHaveLength(1));
  const [first] = children;
  expect((await stat(first.input)).size).toBe(0);
  expect(
    Object.keys(first.env)
      .filter((name) => name.startsWith("CMS_PREVIEW_"))
      .sort(),
  ).toEqual(["CMS_PREVIEW_INPUT_PATH", "CMS_PREVIEW_RENDERER_SHA"]);
  expect(first.process.unref).toHaveBeenCalledOnce();

  expect(await preview("first", renderer.take)).toBe("first");
  expect(children).toHaveLength(1);
  expect(JSON.parse(String(await first.settings))).toMatchObject({
    CMS_PREVIEW_PAGE_ID: "first",
    CMS_PREVIEW_INPUT_PATH: "/preview/input.json",
  });

  expect(await preview("second", renderer.take)).toBe("second");
  expect(children).toHaveLength(2);
  expect(children[1].input).not.toBe(first.input);
  // Each workspace, with its copy of the draft, is gone after its preview.
  expect(await readdir(path.join(directory, "renderers"))).toEqual([]);
});

it("lets a preview join a process that is still starting", async () => {
  const renderer = waitingRenderer(directory, rendererSha);
  renderer.prepare();
  expect(await preview("early", renderer.take)).toBe("early");
  expect(children).toHaveLength(1);
});

it("replaces a waiting process that ended, and removes its workspace", async () => {
  const renderer = waitingRenderer(directory, rendererSha);
  renderer.prepare();
  await vi.waitFor(() => expect(children).toHaveLength(1));
  children[0].process.emit("close", 1);
  expect(await preview("later", renderer.take)).toBe("later");
  expect(children).toHaveLength(2);
  expect(await readdir(path.join(directory, "renderers"))).toEqual([]);
});

it("reports a failed render and leaves no output or draft copy behind", async () => {
  await expect(preview("fails")).rejects.toThrow("Private preview renderer failed");
  expect(await readdir(path.join(directory, "fails", "render"))).toEqual(["dist"]);
  expect(await readdir(path.join(directory, "fails", "render", "dist"))).toEqual([]);
});

it("renders again after an interrupted render left its workspace", async () => {
  const workspace = path.join(directory, "resumed", "render", "renderer");
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  await writeFile(path.join(workspace, "input.json"), "old bytes");
  expect(await preview("resumed")).toBe("resumed");
});

it("keeps the sandbox settings of a development renderer", async () => {
  waitingRenderer(directory, rendererSha, "development").prepare();
  await vi.waitFor(() => expect(children).toHaveLength(1));
  expect(children[0].env.CMS_DEPLOYMENT_ENVIRONMENT).toBe("development");
});
