import { HttpError } from "./functions";
import { HIDDEN_DUPLICATE_MESSAGE } from "./media-upload";

/** Why the server refused a new file for an image, with the step that gets past it. */
export function replaceRefusalMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "The image could not be replaced.";
  if (error instanceof HttpError && error.status === 409 && error.data?.duplicateAssetId === null) {
    return HIDDEN_DUPLICATE_MESSAGE;
  }
  if (error instanceof HttpError && (error.status === 412 || error.status === 428)) {
    return `${message} Refresh the asset before trying again.`;
  }
  if (
    error instanceof HttpError &&
    error.status === 409 &&
    message === "This media asset cannot be replaced until coordinated media deployment is active."
  ) {
    return `${message} Republish the affected page without this image, or unpublish it, before replacing the file.`;
  }
  if (error instanceof HttpError && error.status === 503) {
    return /try again later/i.test(message) ? message : `${message} Try again later.`;
  }
  return message;
}
