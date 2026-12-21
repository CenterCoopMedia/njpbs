import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { PLUGIN_FILE_PREFIX, sealPluginResponse, servePluginFile } from "../../cms-api/src/plugin-files";

/**
 * Serves plugin files on the local Admin server. Local work has no CMS API Worker, so this runs the
 * Worker's own handler over the Functions emulator. Deployed Admin builds do not include it, so the
 * origin is read when a local request arrives and never during a build.
 */
export function localPluginFilesPlugin(functionsOrigin: () => string): Plugin {
  const serve = async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    if (!request.url?.startsWith(PLUGIN_FILE_PREFIX)) return next();
    const origin = `http://${request.headers.host}`;
    const file = await servePluginFile(new Request(new URL(request.url, origin), { method: request.method }), {
      functionsOrigin: functionsOrigin(),
      edgeSecret: "local-cms-edge-only",
      fetchOrigin: fetch,
    });
    const sealed = sealPluginResponse(file, origin);
    response.writeHead(sealed.status, Object.fromEntries(sealed.headers));
    response.end(Buffer.from(await sealed.arrayBuffer()));
  };
  return {
    name: "local-plugin-files",
    configureServer: (server) => void server.middlewares.use(serve),
    configurePreviewServer: (server) => void server.middlewares.use(serve),
  };
}
