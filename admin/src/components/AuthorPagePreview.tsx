import { normalizeSocialLink } from "../../../packages/content-core/src/author-profiles";
import { formatEditorialDate } from "../../../packages/content-core/src/editorial-date-format";
import { AUTHOR_PLATFORMS, PLATFORM_LABELS, type AuthorProfileFormValues } from "../lib/author-profile-form";
import type { AuthorPagePostsState } from "../lib/author-page-posts";
import { AuthorAvatar } from "./ui/AuthorAvatar";

// A small picture of the public author page (site/src/components/AuthorPage.astro) that follows the form
// as a person types. It keeps the order of that page: portrait, name, job title, bio, links, then the
// Posts with the pinned one first and the rest newest first. A Post that the page leaves out is left out
// here too. The Posts arrive in pages without an order by date, so while more pages exist the newest Posts
// are not known: the picture then shows the pinned Post and says what follows.

const POSTS_SHOWN = 3;
const PORTRAIT_WIDTH = 320;

export function AuthorPagePreview({
  hasMore,
  posts,
  postsState,
  title,
  values,
}: {
  hasMore: boolean;
  posts: AuthorPagePostsState["posts"];
  postsState: AuthorPagePostsState["state"];
  title: string;
  values: AuthorProfileFormValues;
}) {
  const name = values.displayName.trim() || "Your public name";
  const links = AUTHOR_PLATFORMS.filter((platform) => values.links[platform].url.trim());
  const listed = posts.filter((post) => !post.noindex && !values.hiddenPostIds.includes(post.id));
  const pinned = listed.find((post) => post.id === values.pinnedPostId);
  const others = hasMore
    ? []
    : listed.filter((post) => post !== pinned).sort((a, b) => b.publishDate.localeCompare(a.publishDate));
  const shown = [...(pinned ? [pinned] : []), ...others].slice(0, POSTS_SHOWN);
  return (
    <section aria-label={title} className="author-page-preview">
      <h2>{title}</h2>
      <div className="author-page-preview__person">
        <div>
          <AuthorAvatar
            className="author-page-preview__portrait"
            displayName={values.displayName}
            displayWidth={PORTRAIT_WIDTH}
            photo={values.photo}
          />
          {values.photo?.credit.trim() ? (
            <p className="author-page-preview__small">Photo: {values.photo.credit}</p>
          ) : null}
        </div>
        <p className="author-page-preview__name">{name}</p>
        {values.jobTitle.trim() ? <p className="author-page-preview__job">{values.jobTitle}</p> : null}
        {values.bio.trim() ? (
          <p className="author-page-preview__bio">{values.bio}</p>
        ) : (
          <p className="field-hint">The short bio will appear here.</p>
        )}
        {links.length > 0 ? (
          <ul className="author-page-preview__links">
            {links.map((platform) => {
              const link = normalizeSocialLink(platform, values.links[platform]);
              return (
                <li key={platform}>
                  {link.ok && link.value ? (
                    <a href={link.value.url} rel="noreferrer" target="_blank">
                      {PLATFORM_LABELS[platform]} <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  ) : (
                    <span>
                      {PLATFORM_LABELS[platform]}: {values.links[platform].url}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
      <div className="author-page-preview__posts">
        <h3>Posts by {name}</h3>
        {shown.length > 0 ? (
          <ul>
            {shown.map((post) => (
              <li key={post.id}>
                {post === pinned ? <span className="author-page-preview__pin">Featured Post</span> : null}
                <span className="author-page-preview__headline">{post.headline}</span>
                <span className="author-page-preview__small">
                  {formatEditorialDate(post.publishDate) ?? post.publishDate}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {hasMore || shown.length === 0 ? (
          <p className="field-hint">
            {postsState === "loading"
              ? "Loading Posts…"
              : postsState === "error"
                ? "The Posts could not be loaded."
                : hasMore
                  ? `${pinned ? "The other Posts follow" : values.pinnedPostId ? "The pinned Post comes first, then the others" : "The Posts stand here"}, newest first.`
                  : "There are no public Posts to show yet."}
          </p>
        ) : null}
      </div>
    </section>
  );
}
