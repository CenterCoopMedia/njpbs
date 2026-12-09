#!/usr/bin/env node
// Use the draft's development build and keep the responsive layout in one offline attachment per page.
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { mkdir, mkdtemp, open, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [number, ...selectedPages] = process.argv.slice(2);
const browser = process.env.NJPBS_VISUAL_REVIEW_CDP;
if (!/^[1-9]\d*$/.test(number) || !browser) {
  throw new Error(
    "Usage: NJPBS_VISUAL_REVIEW_CDP=<sandboxed Chromium CDP URL> node scripts/visual-review.mjs PR [/page/ ...]",
  );
}
const endpoint = new URL(browser);
if (
  endpoint.origin !== `http://127.0.0.1:${endpoint.port}` ||
  endpoint.username ||
  endpoint.password ||
  endpoint.search
) {
  throw new Error("Use a local Chromium CDP endpoint such as http://127.0.0.1:9225");
}

const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const origin = new URL(git(["remote", "get-url", "origin"]));
const repo = origin.pathname.replace(/^\//, "").replace(/\.git$/, "");
if (
  origin.origin !== "https://github.com" ||
  !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
  origin.username ||
  origin.password ||
  origin.search ||
  origin.hash
) {
  throw new Error("The origin must be an explicit HTTPS GitHub repository");
}
const oathgate = join(homedir(), ".local/lib/jawn-ops/current/jawn-ops");
const output = execFileSync(oathgate, ["pr", "view", number, "--repo", repo, "--body", "--json"], { encoding: "utf8" });
const {
  items: [pr],
  complete,
} = JSON.parse(output);
if (!complete || !pr || !/^[a-f\d]{40}$/.test(pr.head_sha))
  throw new Error("Could not read the exact pull request head");
const headRef = `refs/heads/${pr.head_ref}`;
const advertised = git(["ls-remote", "--refs", origin.href, headRef]);
if (!advertised.split("\n").includes(`${pr.head_sha}\t${headRef}`)) {
  throw new Error("The exact pull request head must be on a branch of the origin repository");
}
const declaredPages = /^Visual review pages?:[ \t]*(.+)$/im.exec(pr.body ?? "")?.[1];
const requestedPages = selectedPages.length ? selectedPages : (declaredPages?.split(/[\s,]+/).filter(Boolean) ?? []);
const pages = [...new Set(requestedPages.length ? requestedPages : ["/"])];
if (pages.some((page) => !/^\/(?:[\w-][\w.-]*\/)*$/.test(page))) {
  throw new Error("Review pages must be site paths such as / or /about/");
}

const artifacts = resolve(
  process.env.NJPBS_VISUAL_REVIEW_OUTPUT ?? join(homedir(), "visual-review"),
  `pr-${number}-${pr.head_sha.slice(0, 12)}`,
);
const checkout = process.env.NJPBS_VISUAL_REVIEW_CHECKOUT;
const prepared = process.env.NJPBS_VISUAL_REVIEW_DIST;
if (prepared && !checkout) throw new Error("A prepared build requires NJPBS_VISUAL_REVIEW_CHECKOUT");
const work = checkout ? resolve(checkout) : await mkdtemp(join(tmpdir(), "visual-review-"));
const site = join(work, "site");
const dist = prepared ? await realpath(resolve(work, prepared)) : join(site, "dist");
if (prepared && relative(await realpath(work), dist).startsWith("..")) {
  throw new Error("The prepared build must be inside the checkout");
}
const npm = join(dirname(process.execPath), "npm");
const env = {
  PATH: process.env.PATH,
  ASTRO_TELEMETRY_DISABLED: "1",
  CMS_DEPLOYMENT_ENVIRONMENT: "development",
  CMS_CONTENT_MODE: "published",
  CMS_OFFLINE_BUILD: "1",
  INTERNAL_SURFACES: "0",
};
await mkdir(artifacts, { recursive: true });
const logPath = join(artifacts, "build.log");
const log = await open(logPath, "w");

function run(command, args, commandEnv = env) {
  execFileSync(command, args, { cwd: work, env: commandEnv, stdio: ["ignore", log.fd, log.fd] });
}

async function embedModules(file) {
  const original = await readFile(file, "utf8");
  const { parse, serialize } = await import(pathToFileURL(join(site, "node_modules/parse5/dist/index.js")));
  const { build } = await import(pathToFileURL(join(site, "node_modules/esbuild/lib/main.js")));
  const html = parse(original);
  const modules = [];
  function collect(node) {
    if (node.tagName === "script" && node.attrs.some(({ name, value }) => name === "type" && value === "module")) {
      modules.push(node);
    }
    node.childNodes?.forEach(collect);
  }
  collect(html);
  if (!modules.length) return original;

  const source = modules
    .map((node, index) => {
      const src = node.attrs.find(({ name }) => name === "src")?.value;
      return `import ${JSON.stringify(src ?? `review-inline:${index}`)};`;
    })
    .join("\n");
  const { outputFiles } = await build({
    stdin: { contents: source, resolveDir: dirname(file) },
    bundle: true,
    format: "esm",
    write: false,
    plugins: [
      {
        name: "offline-site-modules",
        setup(builder) {
          builder.onResolve({ filter: /^\// }, ({ path }) => ({ path: join(dist, path) }));
          builder.onResolve({ filter: /^review-inline:/ }, ({ path }) => ({ path, namespace: "review-inline" }));
          builder.onLoad({ filter: /.*/, namespace: "review-inline" }, ({ path }) => ({
            contents: modules[Number(path.split(":")[1])].childNodes.map((node) => node.value).join(""),
            resolveDir: dirname(file),
          }));
        },
      },
    ],
  });
  const [first, ...rest] = modules;
  first.attrs = [{ name: "type", value: "module" }];
  first.childNodes = [{ nodeName: "#text", value: outputFiles[0].text, parentNode: first }];
  for (const node of rest) node.parentNode.childNodes.splice(node.parentNode.childNodes.indexOf(node), 1);
  await writeFile(file, serialize(html));
  return original;
}

let server;
try {
  if (!checkout) {
    run("git", ["init", "-q"]);
    run("git", ["fetch", "-q", "--depth=1", origin.href, headRef]);
    run("git", ["checkout", "-q", "--detach", "FETCH_HEAD"]);
  }
  if (git(["rev-parse", "HEAD"], work) !== pr.head_sha || git(["status", "--porcelain"], work)) {
    throw new Error("The checkout must be clean and match the pull request head");
  }
  if (!checkout) {
    run(npm, ["ci", "--ignore-scripts", "--prefer-offline"]);
    run(npm, ["--prefix", "site", "ci", "--ignore-scripts", "--prefer-offline"]);
  }
  if (!prepared) {
    run(npm, ["run", "functions:build"]);
    run(process.execPath, ["site/scripts/prepare-public-fonts.mjs"], { ...env, CMS_OFFLINE_BUILD: "0" });
    run(npm, ["--prefix", "site", "run", "build"]);
  }

  server = spawn("python3", ["-u", "-m", "http.server", "0", "--bind", "127.0.0.1", "--directory", dist], {
    stdio: ["ignore", "pipe", log.fd],
  });
  const lines = createInterface({ input: server.stdout });
  const [ready] = await Promise.race([once(lines, "line"), once(server, "exit")]);
  const port = /^Serving HTTP on 127\.0\.0\.1 port (\d+) /.exec(String(ready))?.[1];
  if (!port) throw new Error("The local build did not start serving");

  const filenames = [];
  for (const page of pages) {
    const directory = join(artifacts, page.slice(1));
    const attachment = join(directory, page === "/" ? "home.html" : `${page.split("/").at(-2)}.html`);
    const file = join(dist, page, "index.html");
    const original = await embedModules(file);
    await mkdir(directory, { recursive: true });
    const staging = await mkdtemp(join(directory, ".capture-"));
    const pending = join(staging, "page.html");
    try {
      run(
        npm,
        [
          "exec",
          "--yes",
          "--package=node@24.11.1",
          "--package=single-file-cli@2.32.0",
          "--",
          "single-file",
          `http://127.0.0.1:${port}${page}`,
          pending,
          `--browser-server=${browser}`,
          "--block-scripts=false",
          "--insert-meta-noindex=true",
          "--insert-single-file-comment=false",
          "--remove-hidden-elements=false",
          "--remove-unused-styles=false",
          "--remove-unused-fonts=false",
          "--remove-alternative-fonts=false",
          "--remove-alternative-medias=false",
          "--remove-alternative-images=false",
        ],
        { PATH: process.env.PATH },
      );
      const { size } = await stat(pending);
      if (size === 0) throw new Error(`No HTML saved for ${page}`);
      await rename(pending, attachment);
      filenames.push(`${attachment} (${size} bytes)`);
    } finally {
      await writeFile(file, original);
      await rm(staging, { recursive: true });
    }
  }

  const livePages = pages.map((page) => `https://njpbs.org${page}`);
  const note = join(artifacts, "note.txt");
  const [summary, comparison] = (process.env.NJPBS_VISUAL_REVIEW_NOTE ?? pr.title).trim().split(/\r?\n/, 2);
  const compare =
    comparison ?? `Compare with the live page${pages.length === 1 ? "" : "s"} at ${livePages.join(", ")}.`;
  await writeFile(note, `${summary.trim()}\n${compare.trim()}\n`);
  console.log([pr.head_sha, ...filenames, note].join("\n"));
} catch (error) {
  throw new Error(`${error.message}\nBuild log at ${logPath}`);
} finally {
  server?.kill();
  await log.close();
  if (!checkout) await rm(work, { recursive: true });
}
