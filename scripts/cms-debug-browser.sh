#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${CMS_DEBUG_BROWSER_CREDENTIAL_REF:-}" || "$CMS_DEBUG_BROWSER_CREDENTIAL_REF" == REPLACE_ME ]]; then
  echo "Configure CMS_DEBUG_BROWSER_CREDENTIAL_REF" >&2
  exit 1
fi
if [[ "${CMS_DEBUG_BROWSER_APPCHECK_REF:-}" == REPLACE_ME ]]; then
  unset CMS_DEBUG_BROWSER_APPCHECK_REF
fi
if [[ "${CMS_DEBUG_BROWSER_ACCESS_REF:-}" == REPLACE_ME ]]; then
  unset CMS_DEBUG_BROWSER_ACCESS_REF
fi
# The target selects the Admin origin. Development also needs the dev Cloudflare Access
# service token; production Admin has no Access gate, so it refuses one.
export CMS_DEBUG_BROWSER_TARGET="${CMS_DEBUG_BROWSER_TARGET:-production}"
case "$CMS_DEBUG_BROWSER_TARGET" in
  production)
    if [[ -n "${CMS_DEBUG_BROWSER_ACCESS_REF:-}" ]]; then
      echo "CMS_DEBUG_BROWSER_ACCESS_REF is for the development target only" >&2
      exit 1
    fi
    # An unsupervised agent must not open production as staff. The jawn-ops caller check
    # exits 3 to refuse and prints the reason. A machine without the check continues, and
    # a check that fails to run must not lock out a person at a terminal.
    caller_check="${HOME:-}/.local/lib/jawn-ops/access/admin_caller.py"
    if [[ -f "$caller_check" ]]; then
      status=0
      python3 -I "$caller_check" boardwalk cms-debug-browser </dev/null >/dev/null || status=$?
      if [[ $status == 3 ]]; then exit 1; fi
      if [[ $status != 0 ]]; then
        echo "The caller check did not run (exit $status); production opens only from a terminal" >&2
        { : </dev/tty; } 2>/dev/null || exit 1
      fi
    fi ;;
  development)
    if [[ -z "${CMS_DEBUG_BROWSER_ACCESS_REF:-}" ]]; then
      echo "Configure CMS_DEBUG_BROWSER_ACCESS_REF for the development target" >&2
      exit 1
    fi ;;
  *)
    echo "Configure CMS_DEBUG_BROWSER_TARGET as production or development" >&2
    exit 1 ;;
esac

# Keep each credential pipe separate from the MCP JSON-RPC standard input.
exec 3< <(pass show -- "$CMS_DEBUG_BROWSER_CREDENTIAL_REF" </dev/null)
if [[ -n "${CMS_DEBUG_BROWSER_APPCHECK_REF:-}" ]]; then
  # The App Check debug token registered for the agent identity travels on its own pipe.
  exec 4< <(pass show -- "$CMS_DEBUG_BROWSER_APPCHECK_REF" </dev/null)
fi
if [[ "$CMS_DEBUG_BROWSER_TARGET" == development ]]; then
  exec 5< <(pass show -- "$CMS_DEBUG_BROWSER_ACCESS_REF" </dev/null)
fi
exec node scripts/cms-debug-browser.mjs
