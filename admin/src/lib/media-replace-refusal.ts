import { HttpError } from "./functions";
import { HIDDEN_DUPLICATE_MESSAGE } from "./media-upload";
import { failureMessage } from "./upload-failure";

// The server gives one reason for published content and for content that only the live site still shows.
const PUBLISHED_USE_MESSAGE =
  "Published content or the live site uses this image, so its file cannot be replaced. Upload the new file as a new image, then choose it where you need it.";

/** Why the server refused a new file for an image, with the step that gets past it. */
export function replaceRefusalMessage(error: unknown): string {
  const message = failureMessage(error, "The image could not be replaced.");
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
    return PUBLISHED_USE_MESSAGE;
  }
  if (error instanceof HttpError && error.status === 503) {
    return /try again later/i.test(message) ? message : `${message} Try again later.`;
  }
  return message;
}
