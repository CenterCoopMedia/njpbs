#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${CMS_DEBUG_BROWSER_CREDENTIAL_REF:-}" || "$CMS_DEBUG_BROWSER_CREDENTIAL_REF" == REPLACE_ME ]]; then
  echo "Configure CMS_DEBUG_BROWSER_CREDENTIAL_REF" >&2
  exit 1
fi
if [[ "${CMS_DEBUG_BROWSER_APPCHECK_REF:-}" == REPLACE_ME ]]; then
  unset CMS_DEBUG_BROWSER_APPCHECK_REF
fi

# Keep the credential pipe separate from the MCP JSON-RPC standard input.
if [[ -n "${CMS_DEBUG_BROWSER_APPCHECK_REF:-}" ]]; then
  # The App Check debug token registered for the agent identity travels on its own pipe.
  exec node scripts/cms-debug-browser.mjs 3< <(pass show -- "$CMS_DEBUG_BROWSER_CREDENTIAL_REF" </dev/null) \
    4< <(pass show -- "$CMS_DEBUG_BROWSER_APPCHECK_REF" </dev/null)
fi
exec node scripts/cms-debug-browser.mjs 3< <(pass show -- "$CMS_DEBUG_BROWSER_CREDENTIAL_REF" </dev/null)
