"use strict";

// Deployment configuration only; requests never choose these identities.
function readerBinding(env, operationId) {
  if (env.FIREBASE_PROJECT_ID !== "njpbs-site-dev" || env.CMS_DEPLOYMENT_ENVIRONMENT !== "development" ||
      env.CMS_DEV_PUBLISH_ENABLED !== "false" ||
      !/^[0-9]{1,20}$/.test(env.GITHUB_RUN_ID ?? "") || !/^[1-9][0-9]{0,3}$/.test(env.GITHUB_RUN_ATTEMPT ?? "") ||
      Number(env.GITHUB_RUN_ATTEMPT) > 1000) throw new Error("Dev reader deployment authorization refused");
  return { CMS_READER_BRIDGE_ENABLED: "true", PUBLIC_RELEASE_READERS_ENABLED: "true", PUBLIC_RELEASE_COMPOSED_READERS_ENABLED: "true", CMS_READER_BRIDGE_OPERATION_ID: operationId,
    CMS_READER_BRIDGE_FUNCTIONS_CANDIDATE: `functions-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`,
    CMS_READER_BRIDGE_CMS_API_CANDIDATE: `cmsApi-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}` };
}

function devReaderUpdateDeployment(env = process.env) {
  return readerBinding(env, `reader-dev-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`);
}

module.exports = { devReaderUpdateDeployment };
