// Cloudflare Access service-token routing for one origin in a Playwright browser context.
// It imports nothing from the browser scripts, so the CMS debug browser can load it while
// its own entry module is still running.
export async function routeOriginAccess(context, origin, headers) {
  await context.route(
    (url) => url.origin === origin,
    async (route) => {
      let response;
      try {
        // Fetch one hop so Access credentials cannot follow a redirect.
        response = await route.fetch({ headers: { ...route.request().headers(), ...headers }, maxRedirects: 0 });
        await route.fulfill({ response });
      } catch (error) {
        await route.abort(abortCode(error)).catch(() => {});
      } finally {
        await response?.dispose().catch(() => {});
      }
    },
  );
}

// Keep the upstream failure class so the browser's requestfailed names it.
export function abortCode(error) {
  const text = String(error?.message ?? "");
  if (/ENOTFOUND|EAI_AGAIN/.test(text)) return "namenotresolved";
  if (/ECONNREFUSED/.test(text)) return "connectionrefused";
  if (/ECONNRESET|socket hang up/.test(text)) return "connectionreset";
  if (/EHOSTUNREACH|ENETUNREACH/.test(text)) return "addressunreachable";
  if (/ETIMEDOUT|Timeout \d+ms exceeded/.test(text)) return "timedout";
  return "failed";
}
