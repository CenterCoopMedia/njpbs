import { kindCause } from "./provider-call.mjs";

const PROJECT = "njpbs-site-dev";

export function parseDevOperatorCredential(input) {
  let account;
  try {
    account = JSON.parse(input);
  } catch (error) {
    throw new Error("dev_operator_credential_required", kindCause(error));
  }
  if (
    account?.type !== "service_account" ||
    account.project_id !== PROJECT ||
    typeof account.client_email !== "string" ||
    !/^[a-z0-9-]+@njpbs-site-dev\.iam\.gserviceaccount\.com$/.test(account.client_email) ||
    typeof account.private_key !== "string" ||
    !account.private_key.startsWith("-----BEGIN PRIVATE KEY-----\n")
  ) {
    throw new Error("dev_operator_credential_required");
  }
  return account;
}
