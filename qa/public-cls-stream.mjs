/* global document, MutationObserver, window */
// Playwright runs paintedChunk in Chrome's page context.
//
// Stream each scenario's HTML so Chrome paints every parse point of the first view (#1667).
// Without this, the first paint falls wherever the parser is when the blocking stylesheets
// arrive. A box whose size depends on later markup then shifts in some runs only: a centered
// masthead whose summary arrives late, or a table whose later row widens a column.
//
// A proxy in front of the preview server sends the scenario document's head at once and holds
// the body until every head stylesheet has loaded. It then sends the body CHUNK_BYTES at a time.
// After each chunk it waits until Chrome has received the bytes and drawn two frames with no DOM
// change, so each chunk gets its own paint. CLS counts movement in the viewport only, so once
// the parser is past the first viewport the rest of the document goes at once. Later
// documents (the click steps' destinations) pass through unchanged.
//
// Paints fall on CHUNK_BYTES boundaries, so the same markup always gets the same paints. A
// shift that needs a paint inside less than CHUNK_BYTES of markup can still pass. Every chunk
// waits on the throttled connection, so a smaller chunk makes the step slower.
import http from "node:http";

const CHUNK_BYTES = 1024;

// Resolves when the page has painted what it has parsed. Rendering held by a rel=expect link
// (site/src/lib/first-view.ts) paints nothing until its target arrives, and animation frames
// do not run, so a held page returns at once. Returns whether the parser is past the first
// viewport: the last laid-out element starts below it.
async function paintedChunk() {
  const held = [...document.querySelectorAll('link[rel~="expect"][blocking~="render"]')]
    .some(link => !document.getElementById(decodeURIComponent(new URL(link.href).hash.slice(1))));
  if (held) return false;
  for (let changed = true; changed;) {
    changed = false;
    const observer = new MutationObserver(() => { changed = true; });
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    await new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
    observer.disconnect();
  }
  const elements = document.body?.getElementsByTagName("*") ?? [];
  for (let index = elements.length - 1; index >= 0; index -= 1) {
    const [box] = elements[index].getClientRects();
    if (box) return box.top + window.scrollY >= window.innerHeight;
  }
  return false;
}

/**
 * Start the proxy for one scenario run. Call attach() with the page's CDP session (before
 * Network.enable) and the page before navigating to `base`.
 */
export async function startStream(upstream) {
  let cdp;
  let page;
  let streamed = false;
  const urls = new Map();
  const finished = new Set();
  let documentId;
  let received = 0;
  const waiters = new Set();
  const poke = () => {
    for (const waiter of [...waiters]) {
      if (waiter.test()) {
        waiters.delete(waiter);
        waiter.resolve();
      }
    }
  };
  const until = test => test() ? Promise.resolve() : new Promise(resolve => waiters.add({ test, resolve }));

  async function stream(body, res, url) {
    const headEnd = body.indexOf("</head>");
    if (headEnd < 0) return res.end(body);
    const head = body.subarray(0, headEnd).toString("utf8");
    const sheets = [...head.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => tag)
      .filter(tag => /\brel=["']?stylesheet\b/i.test(tag))
      .map(tag => new URL(tag.match(/\bhref=["']?([^"'\s>]+)/i)[1].replaceAll("&amp;", "&"), url).href);
    let sent = headEnd + "</head>".length;
    res.write(body.subarray(0, sent));
    await until(() => sheets.every(sheet => finished.has(sheet)));
    while (sent < body.length) {
      const end = Math.min(body.length, sent + CHUNK_BYTES);
      res.write(body.subarray(sent, end));
      sent = end;
      await until(() => received >= sent);
      if (await page.evaluate(paintedChunk)) break;
    }
    res.end(body.subarray(sent));
  }

  // Every request goes to the preview server's host and port; only the path comes from the
  // browser, so an absolute request URL for another host cannot pick the host.
  const { origin, hostname, port } = new URL(upstream);
  const forward = (path, accept) => new Promise((resolve, reject) => {
    http.get({ hostname, port, path, headers: { accept } }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({ response, body: Buffer.concat(chunks) }));
      response.on("error", reject);
    }).on("error", reject);
  });
  const server = http.createServer(async (req, res) => {
    try {
      const target = new URL(req.url, origin);
      if (target.origin !== origin) return res.writeHead(400).end();
      const { response, body } = await forward(`${target.pathname}${target.search}`, req.headers.accept ?? "*/*");
      const headers = Object.fromEntries(Object.entries(response.headers)
        .filter(([name]) => !["connection", "content-encoding", "content-length", "transfer-encoding"].includes(name)));
      res.writeHead(response.statusCode, headers);
      const html = (response.headers["content-type"] ?? "").includes("text/html");
      if (!html || streamed) return res.end(body);
      streamed = true;
      await stream(body, res, `${base}${target.pathname}${target.search}`);
    } catch (error) {
      res.destroy(error);
    }
  });
  await new Promise(resolve => server.listen(0, hostname, resolve));
  const base = `http://${hostname}:${server.address().port}`;

  return {
    base,
    attach(session, target) {
      cdp = session;
      page = target;
      cdp.on("Network.requestWillBeSent", ({ requestId, request, type }) => {
        urls.set(requestId, request.url);
        if (type === "Document" && documentId === undefined) documentId = requestId;
      });
      cdp.on("Network.dataReceived", ({ requestId, dataLength }) => {
        if (requestId === documentId) received += dataLength;
        poke();
      });
      for (const event of ["Network.loadingFinished", "Network.loadingFailed"]) {
        cdp.on(event, ({ requestId }) => {
          finished.add(urls.get(requestId));
          poke();
        });
      }
    },
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
