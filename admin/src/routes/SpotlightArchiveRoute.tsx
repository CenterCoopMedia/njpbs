import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { LoadingIndicator } from "../components/ui/LoadingIndicator";
import { AsyncActionButton, Button, EmptyState, InlineMessage, Panel, TextInput } from "../components/ui/Primitives";
import { useAuth } from "../context/AuthContext";
import { can } from "../../../packages/content-core/src/rbac";
import { canUseContentStudio } from "../lib/access";
import {
  editSpotlightArchiveStory,
  searchSpotlightArchive,
  type SpotlightArchiveSearch,
  type SpotlightArchiveStory,
} from "../lib/functions";
import { editRecordPath } from "../lib/routes";
import { RequireCapability } from "./RequireCapability";
import { useShell } from "./ShellContext";
import "../workflow-surfaces.css";

type SearchResult = Awaited<ReturnType<typeof searchSpotlightArchive>>;

// The archive stores a story's New Jersey calendar day, so the day is shown without a time zone.
const dayFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

function message(error: unknown): string {
  return error instanceof Error ? error.message : "The archive did not answer. Try again.";
}

function SpotlightArchiveSurface() {
  const { getIdToken } = useAuth();
  const { principal } = useShell();
  const navigate = useNavigate();
  const [fields, setFields] = useState({ query: "", from: "", to: "" });
  const [search, setSearch] = useState<SpotlightArchiveSearch>({ page: 1 });
  const [result, setResult] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const found = await searchSpotlightArchive(await getIdToken(), search);
      if (current === request.current) setResult(found);
    } catch (failure) {
      if (current !== request.current) return;
      setResult(null);
      setError(message(failure));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [getIdToken, search]);

  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load]);

  function submit(event: FormEvent) {
    event.preventDefault();
    setSearch({ ...fields, page: 1 });
  }

  async function edit(story: SpotlightArchiveStory) {
    setOpeningId(story.id);
    setError(null);
    try {
      const post = await editSpotlightArchiveStory(await getIdToken(), story.id);
      await navigate(editRecordPath("post", post.id));
    } catch (failure) {
      setError(message(failure));
      setOpeningId(null);
    }
  }

  const mayEdit = can(principal, "content.edit.any");
  const page = result?.page ?? 1;
  const pages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;

  return (
    <section className="activity-surface" aria-labelledby="spotlight-archive-heading">
      <div className="surface-intro">
        <div>
          <h2 id="spotlight-archive-heading">NJ Spotlight archive</h2>
          <p>Edit copies a story into Posts as a draft. Readers see the archive story until you publish the draft.</p>
        </div>
      </div>

      <form className="activity-filters archive-search" role="search" aria-label="Search the archive" onSubmit={submit}>
        <div className="compact-field activity-search-field">
          <label htmlFor="archive-query">Title or byline</label>
          <TextInput
            id="archive-query"
            type="search"
            maxLength={200}
            value={fields.query}
            onChange={(event) => setFields({ ...fields, query: event.target.value })}
          />
        </div>
        <div className="compact-field">
          <label htmlFor="archive-from">From</label>
          <TextInput
            id="archive-from"
            type="date"
            value={fields.from}
            onChange={(event) => setFields({ ...fields, from: event.target.value })}
          />
        </div>
        <div className="compact-field">
          <label htmlFor="archive-to">To</label>
          <TextInput
            id="archive-to"
            type="date"
            value={fields.to}
            onChange={(event) => setFields({ ...fields, to: event.target.value })}
          />
        </div>
        <Button type="submit" variant="primary">
          Search
        </Button>
      </form>

      {error ? (
        <InlineMessage tone="error" title="The archive could not do that">
          <span>{error}</span>
          {result ? null : <Button onClick={() => void load()}>Try again</Button>}
        </InlineMessage>
      ) : null}

      {loading ? (
        <Panel className="loading-panel">
          <LoadingIndicator label="Searching the archive" />
        </Panel>
      ) : null}

      {!loading && result ? (
        <>
          <div className="activity-results-meta" aria-live="polite">
            <span>
              {result.total.toLocaleString("en-US")} {result.total === 1 ? "story" : "stories"}
            </span>
          </div>
          {result.stories.length === 0 ? (
            <EmptyState title="No stories match" description="Try fewer words or a wider range of dates." />
          ) : (
            <Panel aria-label="Archive stories">
              <ul className="archive-story-list">
                {result.stories.map((story) => (
                  <li key={story.id}>
                    <div>
                      <h3>{story.title}</h3>
                      <p>
                        {dayFormat.format(new Date(`${story.date}T00:00:00Z`))}
                        {story.byline ? ` · ${story.byline}` : ""}
                        {story.inPosts ? " · In Posts" : ""}
                      </p>
                    </div>
                    {mayEdit ? (
                      <AsyncActionButton
                        aria-label={`Edit ${story.title}`}
                        disabled={openingId !== null}
                        label="Edit"
                        pending={openingId === story.id}
                        pendingAnnouncement="Opening the story in Posts."
                        pendingLabel="Opening…"
                        onClick={() => void edit(story)}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          {pages > 1 ? (
            <div className="activity-pagination">
              <Button disabled={page <= 1} onClick={() => setSearch({ ...search, page: page - 1 })}>
                Previous
              </Button>
              <span>
                Page {page} of {pages}
              </span>
              <Button disabled={page >= pages} onClick={() => setSearch({ ...search, page: page + 1 })}>
                Next
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

export function SpotlightArchiveRoute() {
  return (
    <RequireCapability allowed={canUseContentStudio} notice="The archive isn't available for your account.">
      <SpotlightArchiveSurface />
    </RequireCapability>
  );
}
