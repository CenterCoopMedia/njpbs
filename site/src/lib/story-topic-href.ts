import { archiveTopicSlug } from "../../../packages/content-core/src/archive-topics";
import { spotlightMoved } from "../../../packages/content-core/src/spotlight-move";
import { postIndexFilterHref } from "./post-index-links";

// The Worker answers the topic pages under the same condition (public-no-build-entry.ts).
const topicPages = spotlightMoved(process.env.CMS_DEPLOYMENT_ENVIRONMENT);

/** A topic under a story with the NJ Spotlight label opens its page in that section, where the section is on. */
export function storyTopicHref(
  { spotlightNews }: { spotlightNews?: boolean },
  filter: "category" | "tag",
  label: string,
): string {
  const slug = spotlightNews && topicPages && archiveTopicSlug(label);
  return slug ? `/njspotlight/topics/${slug}/` : postIndexFilterHref(filter, label);
}
