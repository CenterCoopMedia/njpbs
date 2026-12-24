import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isPublishable } from "../../../packages/content-core/src/publish-gate";
import { RELATED_POSTS_MAX } from "../../../packages/content-core/src/related-posts";
import { ContentShelfPicker, ContentShelfSources } from "./ContentShelfPicker";
import { ActionControl } from "./ui/ActionControl";
import "./RelatedPostsEditor.css";

/** The live title, or null when the public read would drop the Post (withdrawn, archived, deleted or not yet live). */
function publishedTitle(record: Record<string, unknown>): string | null {
  if (!isPublishable(record as Parameters<typeof isPublishable>[0], new Date())) return null;
  const published = record.published;
  const metadata =
    published && typeof published === "object" ? (published as { metadata?: { title?: unknown } }).metadata : null;
  return typeof metadata?.title === "string" && metadata.title.trim() ? metadata.title.trim() : null;
}

const isSpotlightStory = (id: unknown) => typeof id === "string" && id.startsWith("wp-njspotlight-news-");

/** The name of the list, as readers see it on the page of this Post. */
export const relatedPostsTitle = (ownId: unknown) => (isSpotlightStory(ownId) ? "Related stories" : "Related links");

/** Related links (#364): published Posts picked by id. The public page shows only the ones live at each read. */
export function RelatedPostsEditor({
  ids,
  ownId,
  onChange,
  disabled,
}: {
  ids: readonly string[];
  ownId?: string;
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  const { loadRecord, loadArchiveTitles } = useContext(ContentShelfSources);
  const name = relatedPostsTitle(ownId);
  const [titles, setTitles] = useState<Record<string, string | null>>({});
  const [notice, setNotice] = useState("");
  const group = useRef<HTMLFieldSetElement>(null);
  const pendingFocus = useRef<number | null>(null);

  const missing = ids.filter((id) => !(id in titles));
  const missingKey = missing.join("\n");
  useEffect(() => {
    if (!missingKey) return;
    let current = true;
    const wanted = missingKey.split("\n");
    // An NJ Spotlight story can name stories that are only in the archive, which readers can open.
    const stories = wanted.filter(isSpotlightStory);
    if (stories.length)
      void Promise.resolve(loadArchiveTitles?.(stories))
        .catch(() => undefined)
        .then((found) => {
          const shown = stories.map((id) => [
            id,
            found ? (found[id] ?? null) : `NJ Spotlight story ${id.split("-").at(-1)}`,
          ]);
          if (current) setTitles((known) => ({ ...known, ...Object.fromEntries(shown) }));
        });
    for (const id of loadRecord ? wanted.filter((id) => !isSpotlightStory(id)) : []) {
      loadRecord!("post", id)
        .then((result) => (result.status === "ready" ? publishedTitle(result.record) : null))
        .catch(() => null)
        .then((title) => {
          if (current) setTitles((known) => ({ ...known, [id]: title }));
        });
    }
    return () => {
      current = false;
    };
  }, [missingKey, loadRecord, loadArchiveTitles]);

  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    pendingFocus.current = null;
    const buttons = group.current?.querySelectorAll<HTMLButtonElement>('button[data-action="remove-item"]');
    (buttons?.[Math.min(target, buttons.length - 1)] ?? group.current)?.focus();
  }, [ids]);

  const label = (id: string) =>
    id in titles ? (titles[id] ?? "Post that is not published") : "Loading the Post title";

  return (
    <fieldset ref={group} tabIndex={-1} className="record-field-group related-posts-editor" disabled={disabled}>
      <legend>{name}</legend>
      <p className="muted">
        {isSpotlightStory(ownId)
          ? "Shown after the text of this story. A story that readers cannot open is left out automatically."
          : "Shown after the body in the Reading layout. A Post that is withdrawn or not published is left out automatically."}
      </p>
      {ids.length > 0 && (
        <ol>
          {ids.map((id, index) => (
            <li key={id}>
              {/* One line per row, so a title that loads later cannot move the panel. */}
              <span className="related-posts-editor__title" title={label(id)}>
                {label(id)}
              </span>
              <ActionControl
                action="remove-item"
                label="Remove"
                accessibleName={`Remove ${label(id)} from ${name.toLowerCase()}`}
                disabled={disabled}
                onClick={() => {
                  pendingFocus.current = index;
                  onChange(ids.filter((value) => value !== id));
                  setNotice(`Removed ${label(id)}. Save and publish to apply.`);
                }}
              />
            </li>
          ))}
        </ol>
      )}
      <p className="muted">
        {ids.length} of {RELATED_POSTS_MAX} Posts selected.
      </p>
      {ids.length < RELATED_POSTS_MAX && (
        <ContentShelfPicker
          purpose="related"
          disabled={disabled}
          onAdd={() => undefined}
          onAddPost={(card, postId) => {
            const title = typeof card.title === "string" ? card.title : "";
            if (postId === ownId) {
              setNotice("A Post cannot link to itself.");
              return;
            }
            if (ids.includes(postId)) {
              setNotice(`${title} is already a related link.`);
              return;
            }
            setTitles((known) => ({ ...known, [postId]: title || null }));
            onChange([...ids, postId]);
            setNotice(`Added ${title}. Save and publish to apply.`);
          }}
        />
      )}
      <p role="status">{notice}</p>
    </fieldset>
  );
}
