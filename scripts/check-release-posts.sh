#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# -ne 1 || $1 != /* ]]; then
  echo "Usage: check-release-posts.sh <absolute-prepared-artifact-path>" >&2
  exit 64
fi

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
site_root="$repository_root/site"
operator_path="$site_root/scripts/check-release-posts.ts"
tsx_import="$site_root/node_modules/tsx/dist/loader.mjs"
credential_environment_variables=(
  CF_API_KEY
  CF_API_TOKEN
  CLOUDFLARE_API_KEY
  CLOUDFLARE_API_TOKEN
  CLOUDFLARE_EMAIL
  FIREBASE_CONFIG
  FIRESTORE_EMULATOR_HOST
  GOOGLE_API_KEY
  GOOGLE_APPLICATION_CREDENTIALS
  GOOGLE_APPLICATION_CREDENTIALS_JSON
  NODE_OPTIONS
)

cd "$site_root"
export NODE_PATH="$site_root/node_modules"
for variable in "${credential_environment_variables[@]}"; do
  if [[ -v $variable ]]; then
    echo "Release Post check inherited process environment is not allowed" >&2
    exit 78
  fi
done
if [[ ${CREDENTIALS_DIRECTORY:-} != /* ]]; then
  echo "Release Post check credentials are unavailable" >&2
  exit 78
fi

exec 4<"$CREDENTIALS_DIRECTORY/firebase-service-account"
if [[ ${CMS_DEPLOYMENT_ENVIRONMENT:-} == "development" ]]; then
  exec 5<"$CREDENTIALS_DIRECTORY/cloudflare-access-service-token"
fi
unset CREDENTIALS_DIRECTORY
exec /usr/bin/node --import "$tsx_import" "$operator_path" "$@"
