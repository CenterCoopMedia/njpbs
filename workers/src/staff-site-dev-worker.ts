import { serveDevStaffSite } from "./staff-site-worker";
import { publicationTarget } from "../../functions/lib/publication-target";

const siteOrigin = "https://dev-public.example.org";

/**
 * The public Worker admits a dataset file by the viewer's address and Cloudflare's request data. The admitted request
 * has neither, so this takes both from the request that Cloudflare gave the gateway. No other header is a source.
 */
function withViewer(request: Request, viewer: Request): RequestInit {
  const address = viewer.headers.get("cf-connecting-ip");
  if (!viewer.cf || !address) return {};
  const headers = new Headers(request.headers);
  headers.set("cf-connecting-ip", address);
  return { headers, cf: viewer.cf };
}

async function fetchDevPublic(request: Request, viewer: Request, env: DevStaffSiteBindings): Promise<Response> {
  // The Admin handoff can resume an Access callback URL. Consume it after
  // admission without copying its one-time query credentials to the origin.
  if (new URL(request.url).pathname === "/cdn-cgi/access/authorized") {
    return new Response(null, { status: 302, headers: { location: `${siteOrigin}/` } });
  }
  // The service binding reaches only the private dev Worker. Keep the dev URL
  // so asset redirects stay on the admitted host, without any origin credential.
  const url = new URL(request.url);
  const upstream = await env.DEV_PUBLIC.fetch(
    new Request(request, {
      ...withViewer(request, viewer),
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    }),
  );
  if (upstream.status === 401 || upstream.status === 403) {
    await upstream.body?.cancel();
    throw new Error("Dev origin refused");
  }
  if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) {
    const location = upstream.headers.get("location");
    const target = location ? new URL(location, url) : null;
    await upstream.body?.cancel();
    // Release readers compare Location exactly, so it passes as sent. An
    // off-site target passes only as a rendered content link; anything else
    // (an Access challenge) stays refused.
    if (
      !target ||
      target.username ||
      target.password ||
      (target.origin !== siteOrigin && !upstream.headers.has("x-njpbs-content-source"))
    ) {
      throw new Error("Dev origin redirect refused");
    }
    const redirectedHeaders = new Headers(upstream.headers);
    redirectedHeaders.delete("content-length");
    redirectedHeaders.delete("content-encoding");
    return new Response(null, { status: upstream.status, headers: redirectedHeaders });
  }
  return upstream;
}

// This deployment has no production bindings or production admission mode.
export default {
  fetch(request: Request, env: DevStaffSiteBindings) {
    return serveDevStaffSite(
      request,
      env,
      (cleanRequest) => fetchDevPublic(cleanRequest, request, env),
      siteOrigin,
      publicationTarget("development").workerName,
    );
  },
} satisfies ExportedHandler<DevStaffSiteBindings>;
