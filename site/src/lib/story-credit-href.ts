import { archiveAuthorSlug } from "../../../packages/content-core/src/archive-authors";
import { spotlightMoved } from "../../../packages/content-core/src/spotlight-move";
import { postCreditHref } from "./post-index-links";

// The Worker answers the archive's author pages under the same condition (public-no-build-entry.ts).
const archiveAuthorPages = spotlightMoved(process.env.CMS_DEPLOYMENT_ENVIRONMENT);

/** A name in a story from the NJ Spotlight site opens the archive's author page, where these are on. */
export function storyCreditHref(credit: Parameters<typeof postCreditHref>[0], wordPressStory = false): string | null {
  if (!wordPressStory || !archiveAuthorPages || credit.authorId) return postCreditHref(credit);
  const author = archiveAuthorSlug(credit.name);
  return author && `/authors/${author}/`;
}
