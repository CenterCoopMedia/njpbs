// Cloudflare Worker entry for the report-a-problem edge. Deliberately thin: it
// binds the real Workers globals (fetch, Date.now, console.log) as the injected
// dependencies and hands off to handleReport or handleCspReport, which hold all
// the logic and are unit-tested without the Workers runtime. See report-intake.ts
// and csp-report.ts.
import { CSP_REPORT_PATH, handleCspReport } from "./csp-report";
import { handleReport } from "./report-intake";
import type { Env, HandleDeps } from "./report-intake";

const deps: HandleDeps = {
  fetch: (input, init) => fetch(input, init as RequestInit),
  now: () => Date.now(),
};

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname === CSP_REPORT_PATH) {
      return handleCspReport(request, (line) => console.log(line));
    }
    return handleReport(request, env, deps);
  },
};
