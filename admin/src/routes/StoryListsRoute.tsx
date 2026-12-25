import { LoadSavedVersion } from "../components/LoadSavedVersion";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Link, useBeforeUnload, useBlocker, useNavigate, useParams } from "react-router";
import { formatEditorialDate } from "../../../packages/content-core/src/editorial-date-format";
import { hasCapability } from "../../../packages/content-core/src/rbac";
import { STORY_LIST_MAX, STORY_LIST_NAME_MAX } from "../../../packages/content-core/src/story-list";
import { EditorFrameHeader } from "../components/EditorFrameHeader";
import { ReorderHandle } from "../components/ReorderHandle";
import { ActionControl } from "../components/ui/ActionControl";
import {
  AsyncActionButton,
  Button,
  EmptyState,
  InlineMessage,
  Panel,
  Select,
  TextInput,
} from "../components/ui/Primitives";
import { SkeletonBlock, SkeletonRegion, SkeletonText } from "../components/ui/Skeleton";
import { useAuth } from "../context/AuthContext";
import { useReorder } from "../hooks/useReorder";
import { canUseContentStudio } from "../lib/access";
import type { ExitSaveOutcome } from "../lib/exit-save";
import { DEFAULT_CONTENT_QUERY, encodeContentQuery } from "../lib/content-query";
import {
  HttpError,
  cmsChangeStoryList,
  cmsGetStoryList,
  cmsListContent,
  cmsListStoryLists,
  type StoryListChange,
  type StoryListDetail,
  type StoryListStory,
  type StoryListSummary,
} from "../lib/functions";
import { editRecordPath, storyListsPath } from "../lib/routes";
import { useRegisterExitGuard } from "./ExitGuard";
import { LeaveGuardDialog } from "./LeaveGuardDialog";
import { RequireCapability } from "./RequireCapability";
import { useShell } from "./ShellContext";
import "../components/settings-workspace.css";
import "../components/story-lists.css";

export interface StoryListsApi {
  list: () => Promise<{ lists: StoryListSummary[] }>;
  get: (id: string) => Promise<StoryListDetail>;
  /** The stories changed last, and the number of all matches. */
  search: (query: string) => Promise<{ stories: StoryListStory[]; total: number }>;
  change: (body: StoryListChange) => Promise<Partial<StoryListDetail>>;
}

const RETRY_DELAYS = [1_000, 3_000, 8_000];
const RESULT_LIMIT = 8;
const storyCount = (count: number) => `${count} ${count === 1 ? "story" : "stories"}`;
const sameIds = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((id, index) => id === right[index]);
const isTransient = (error: unknown) =>
  !(error instanceof HttpError) || error.status === 429 || (error.status >= 500 && !error.sessionContinues);
const errorText = (error: unknown, fallback: string) =>
  error instanceof HttpError && error.status < 500 ? error.message : fallback;

/** A read that repeats itself after a short network or server fault. */
async function readWithRetry<T>(read: () => Promise<T>, current: () => boolean): Promise<T> {
  for (const delay of RETRY_DELAYS) {
    try {
      return await read();
    } catch (error) {
      if (!isTransient(error) || !current()) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return read();
}

function storyNote(story: StoryListStory): string {
  if (story.state === "gone") return "Readers do not see it. You can remove it from the list.";
  if (story.state === "not_live") return "Not live. Readers see it here after you publish the story.";
  return story.date ? `Published ${formatEditorialDate(story.date)}` : "Published";
}

/** The two places on a story where readers see the list. Only live stories count. */
function ReaderPreview({ name, stories }: { name: string; stories: readonly StoryListStory[] }) {
  const live = stories.filter((story) => story.state === "live");
  const title = name.trim() || "Name of the list";
  return (
    <section className="story-lists-preview" aria-labelledby="story-lists-preview-heading">
      <h3 id="story-lists-preview-heading">What readers see</h3>
      {live.length < 2 ? (
        <p className="muted">Readers see the list when two or more of its stories are live.</p>
      ) : (
        <>
          <p className="muted">This is the list on its first story. Stories that are not live do not show.</p>
          <p className="story-lists-preview-label">Under the headline</p>
          <p className="story-lists-preview-line">
            Part 1 of {live.length}: <strong>{title}</strong>
          </p>
          <p className="story-lists-preview-label">At the end of the story</p>
          <div className="story-lists-preview-box">
            <strong>{title}</strong>
            <ol>
              {live.map((story, index) => (
                <li key={story.id}>
                  <span>{story.title}</span>
                  {index === 0 ? <small>You are reading this</small> : null}
                </li>
              ))}
            </ol>
          </div>
        </>
      )}
    </section>
  );
}

function StorySearch({
  api,
  listId,
  lists,
  storyIds,
  onAdd,
}: {
  api: StoryListsApi;
  listId: string;
  lists: readonly StoryListSummary[];
  storyIds: readonly string[];
  onAdd: (story: StoryListStory) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ query: string; stories: StoryListStory[] | null; total: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const wanted = query.trim();
  useEffect(() => {
    if (!wanted) {
      setResult(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      readWithRetry(
        () => api.search(wanted),
        () => current,
      ).then(
        (found) => current && setResult({ query: wanted, ...found }),
        () => current && setResult({ query: wanted, stories: null, total: 0 }),
      );
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [api, wanted, attempt]);
  const settled = result?.query === wanted ? result : null;
  const stories = result?.stories ?? [];
  const full = storyIds.length >= STORY_LIST_MAX;
  return (
    <div className="story-lists-search">
      <label className="editor-field-label" htmlFor={id}>
        Add a story
      </label>
      <TextInput
        id={id}
        type="search"
        autoComplete="off"
        placeholder="Search Posts by title…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {full ? <p className="muted">This list is full. A list holds up to {STORY_LIST_MAX} stories.</p> : null}
      <p className="muted" role="status">
        {!wanted
          ? "You can add a draft. Readers see it here after you publish it."
          : !settled
            ? "Searching…"
            : settled.stories
              ? settled.stories.length
                ? settled.total > settled.stories.length
                  ? `${storyCount(settled.total)} found. The ${settled.stories.length} changed last are shown.`
                  : `${storyCount(settled.total)} found`
                : "No stories found. Try other words from the title."
              : "The search did not work."}
      </p>
      {settled && !settled.stories ? (
        <Button onClick={() => setAttempt((value) => value + 1)}>Search again</Button>
      ) : null}
      {wanted && stories.length ? (
        <ul className="story-lists-results">
          {stories.map((story) => {
            const other = lists.find((list) => list.id !== listId && list.postIds.includes(story.id));
            const added = storyIds.includes(story.id);
            return (
              <li key={story.id}>
                <p className="site-nav-item-summary">
                  <strong>{story.title}</strong>
                  <span className="muted">
                    {other ? `In the list “${other.name}”. A story can be in one list.` : storyNote(story)}
                  </span>
                </p>
                <Button
                  aria-label={added ? `${story.title} is in this list` : `Add ${story.title}`}
                  aria-disabled={added || undefined}
                  disabled={full || Boolean(other)}
                  onClick={() => (added ? undefined : onAdd(story))}
                >
                  {added ? "Added" : "Add"}
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function EditorSkeleton({ rows }: { rows: number }) {
  return (
    <SkeletonRegion label="Loading the story list" className="panel panel-default admin-settings-panel">
      <div className="panel-heading">
        <h2>
          <SkeletonText width="16rem" />
        </h2>
      </div>
      <div className="settings-section-fields">
        <SkeletonBlock height={120} radius="panel" />
        <SkeletonBlock height={140 + rows * 70} radius="panel" />
      </div>
    </SkeletonRegion>
  );
}

interface Baseline {
  name: string;
  ids: string[];
  version: number;
  published: boolean;
  unpublishedChanges: boolean;
}
const NEW_LIST: Baseline = { name: "", ids: [], version: 0, published: false, unpublishedChanges: false };
const baselineOf = ({ list }: StoryListDetail): Baseline => ({
  name: list.name,
  ids: list.postIds,
  version: list.version,
  published: list.published,
  unpublishedChanges: list.unpublishedChanges,
});

type ListAction = StoryListChange["action"];
const writesContent = (action: ListAction): action is "save" | "publish" => action === "save" || action === "publish";
const DONE: Partial<Record<ListAction, string>> = {
  save: "Draft saved. The public site did not change.",
  publish: "Published. Readers see this list on its live stories.",
  unpublish: "Readers no longer see this list. Its stories did not change.",
};

/** The form of one list: its load, its unsaved work, and every request that changes it. */
function useStoryListDraft({
  id,
  isNew,
  api,
  onSaved,
  onRemoved,
}: {
  id: string;
  isNew: boolean;
  api: StoryListsApi;
  onSaved: (list: StoryListSummary) => void;
  onRemoved: (id: string) => void;
}) {
  const [baseline, setBaseline] = useState<Baseline | null>(isNew ? NEW_LIST : null);
  const [name, setName] = useState("");
  const [stories, setStories] = useState<StoryListStory[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<ListAction | null>(null);
  const [problem, setProblem] = useState<{ text: string; conflict: boolean } | null>(null);
  const [notice, setNotice] = useState("");
  const [removed, setRemoved] = useState(false);
  const latest = useRef({ name, stories });
  latest.current = { name, stories };
  const pendingRef = useRef(false);
  // The list id is the key of the editor, so a list that was just created keeps its form.
  const startsNew = useRef(isNew);

  useEffect(() => {
    if (startsNew.current && attempt === 0) return;
    let current = true;
    setLoadError(null);
    readWithRetry(
      () => api.get(id),
      () => current,
    ).then(
      (detail) => {
        if (!current) return;
        setBaseline(baselineOf(detail));
        setName(detail.list.name);
        setStories(detail.stories);
        setProblem(null);
      },
      (error) => {
        if (current) setLoadError(errorText(error, "The list could not be loaded."));
      },
    );
    return () => {
      current = false;
    };
  }, [api, id, attempt]);

  const ids = stories.map((story) => story.id);
  const dirty = !removed && baseline !== null && (name.trim() !== baseline.name || !sameIds(ids, baseline.ids));
  const dirtyRef = useRef(dirty);
  useLayoutEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  function accept(action: ListAction, saved: StoryListDetail, sent: typeof latest.current) {
    setBaseline(baselineOf(saved));
    // Work done during the request stays in the form as a new change.
    const untouched = latest.current.name === sent.name && latest.current.stories === sent.stories;
    if (writesContent(action) && untouched) {
      setName(saved.list.name);
      setStories(saved.stories);
      dirtyRef.current = false;
    }
    setNotice(DONE[action] ?? "");
    onSaved(saved.list);
  }

  async function send(action: ListAction): Promise<boolean> {
    if (pendingRef.current || !baseline) return false;
    const sent = latest.current;
    if (writesContent(action) && !sent.name.trim()) {
      setProblem({ text: "Enter a name for the list.", conflict: false });
      return false;
    }
    pendingRef.current = true;
    setPending(action);
    setProblem(null);
    setNotice("");
    const target = { id, baseVersion: baseline.version };
    try {
      const { list, stories: rows } = await api.change(
        writesContent(action)
          ? { action, ...target, name: sent.name.trim(), postIds: sent.stories.map((story) => story.id) }
          : { action, ...target },
      );
      pendingRef.current = false;
      if (list && rows) accept(action, { list, stories: rows }, sent);
      else {
        dirtyRef.current = false;
        setRemoved(true);
        onRemoved(id);
      }
      return true;
    } catch (error) {
      setProblem({
        text: errorText(error, "The change was not saved. Your work is still here. Try again."),
        conflict: error instanceof HttpError && error.data.code === "story_list_conflict",
      });
      return false;
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  }

  return {
    baseline,
    name,
    setName,
    stories,
    setStories,
    dirty,
    dirtyRef,
    pending,
    pendingRef,
    problem,
    notice,
    removed,
    loadError,
    send,
    reload: () => {
      // The form leaves the page during the read, so nobody types into content that it replaces.
      setBaseline(null);
      setAttempt((value) => value + 1);
    },
  };
}
type StoryListDraft = ReturnType<typeof useStoryListDraft>;

/** Ask before unsaved work is lost, on a route change, a sign-out or a closed tab. */
function StoryListLeaveGuard({
  id,
  isNew,
  draft,
  canEdit,
}: {
  id: string;
  isNew: boolean;
  draft: StoryListDraft;
  canEdit: boolean;
}) {
  const navigate = useNavigate();
  const { dirty, dirtyRef, pending, pendingRef, send } = draft;
  const saveBeforeExit = async (): Promise<ExitSaveOutcome> => {
    if (!(await send("save"))) return { status: "failed" };
    return dirtyRef.current
      ? { status: "unsaved-elsewhere", items: ["Changes you made during the save"] }
      : { status: "saved" };
  };
  useRegisterExitGuard({ saving: pending !== null, hasUnsavedWork: () => dirtyRef.current, save: saveBeforeExit });
  useBeforeUnload(
    useCallback(
      (event) => {
        if (dirtyRef.current || pendingRef.current) {
          event.preventDefault();
          event.returnValue = "";
        }
      },
      [dirtyRef, pendingRef],
    ),
  );
  const heldForSave = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if ([currentLocation.pathname, storyListsPath(id)].includes(nextLocation.pathname)) return false;
    heldForSave.current = pendingRef.current;
    return dirtyRef.current || pendingRef.current;
  });
  useEffect(() => {
    if (blocker.state !== "blocked" || pending || !heldForSave.current) return;
    heldForSave.current = false;
    if (!dirty) blocker.proceed();
  }, [blocker, dirty, pending]);
  // The address follows a first save or a delete, but never replaces the page a person chose during it.
  const created = isNew && draft.baseline !== null && draft.baseline.version > 0;
  const address = draft.removed ? storyListsPath() : created ? storyListsPath(id) : null;
  useEffect(() => {
    if (address && !pending && blocker.state === "unblocked") navigate(address, { replace: true });
  }, [address, blocker.state, navigate, pending]);
  if (blocker.state !== "blocked" || (pending && heldForSave.current)) return null;
  return (
    <LeaveGuardDialog
      onCancel={() => blocker.reset()}
      onConfirm={() => {
        dirtyRef.current = false;
        blocker.proceed();
      }}
      onSave={canEdit ? saveBeforeExit : undefined}
    />
  );
}

function StoryRows({
  stories,
  canEdit,
  onChange,
  announce,
}: {
  stories: StoryListStory[];
  canEdit: boolean;
  onChange: (stories: StoryListStory[]) => void;
  announce: (text: string) => void;
}) {
  const rows = useRef<HTMLOListElement>(null);
  const focusAfterRemove = useRef<number | null>(null);
  function place(id: string, to: number) {
    const story = stories.find((item) => item.id === id);
    if (!story) return;
    const next = stories.filter((item) => item !== story);
    next.splice(to, 0, story);
    onChange(next);
  }
  const reorder = useReorder({
    items: stories.map((story) => ({ id: story.id, label: story.title })),
    disabled: !canEdit,
    onMove: (id, { targetId, after }) => {
      const others = stories.filter((story) => story.id !== id);
      place(id, others.findIndex((story) => story.id === targetId) + Number(after));
    },
  });
  useLayoutEffect(() => {
    const index = focusAfterRemove.current;
    if (index === null) return;
    focusAfterRemove.current = null;
    const buttons = rows.current?.querySelectorAll<HTMLButtonElement>('button[data-action="remove-item"]');
    (buttons?.[Math.min(index, buttons.length - 1)] ?? rows.current)?.focus();
  }, [stories]);
  function step(story: StoryListStory, to: number) {
    place(story.id, to);
    announce(`${story.title} moved to position ${to + 1} of ${stories.length}.`);
  }
  return (
    <>
      <p aria-atomic="true" className="sr-only" role="status">
        {reorder.announcement}
      </p>
      <p id={reorder.helpId} className="sr-only">
        {reorder.instructions}
      </p>
      <ol className="site-nav-list" ref={rows} tabIndex={-1} aria-label="Stories in this list">
        {stories.map((story, index) => (
          <li {...reorder.itemProps(story.id)} className="site-nav-item" key={story.id}>
            <div className="site-nav-item-row">
              {canEdit ? (
                <ReorderHandle {...reorder.handleProps(story.id)} aria-label={`Reorder ${story.title}`} />
              ) : null}
              <p className="site-nav-item-summary">
                {story.state === "gone" ? (
                  <strong>{story.title}</strong>
                ) : (
                  <Link to={editRecordPath("post", story.id)}>{story.title}</Link>
                )}
                <span className="muted">{storyNote(story)}</span>
              </p>
              {canEdit ? (
                <div className="site-nav-item-actions" role="group" aria-label={`Arrange ${story.title}`}>
                  <ActionControl
                    action="move-up"
                    accessibleName={`Move up, ${story.title}`}
                    disabled={index === 0}
                    onClick={() => step(story, index - 1)}
                  />
                  <ActionControl
                    action="move-down"
                    accessibleName={`Move down, ${story.title}`}
                    disabled={index === stories.length - 1}
                    onClick={() => step(story, index + 1)}
                  />
                  <ActionControl
                    action="remove-item"
                    label="Remove"
                    accessibleName={`Remove ${story.title} from this list`}
                    variant="danger-quiet"
                    onClick={() => {
                      focusAfterRemove.current = index;
                      onChange(stories.filter((item) => item !== story));
                      announce(`${story.title} removed from this list.`);
                    }}
                  />
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}

function siteState({ published, unpublishedChanges }: Baseline): string {
  if (!published) return "Not published";
  return unpublishedChanges ? "Published. The saved draft has changes that readers do not see." : "Published";
}

function StoryListInspector({
  draft,
  baseline,
  canEdit,
  canPublish,
}: {
  draft: StoryListDraft;
  baseline: Baseline;
  canEdit: boolean;
  canPublish: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const { pending, stories, send } = draft;
  const saved = baseline.version > 0;
  return (
    <aside className="settings-section-inspector" aria-label="Preview and publication">
      <div className="settings-section-inspector-content">
        <ReaderPreview name={draft.name} stories={stories} />
        <dl className="public-banner-status" aria-label="Story list status">
          <div>
            <dt>Edit state</dt>
            <dd>{draft.dirty ? "Unsaved changes" : "No unsaved changes"}</dd>
          </div>
          <div>
            <dt>On the site</dt>
            <dd>{siteState(baseline)}</dd>
          </div>
        </dl>
        <div className="story-lists-more">
          {saved && baseline.published && canPublish ? (
            <AsyncActionButton
              label="Stop showing the list"
              pending={pending === "unpublish"}
              pendingLabel="Working…"
              disabled={pending !== null}
              onClick={() => void send("unpublish")}
            />
          ) : null}
          {saved && (baseline.published ? canPublish : canEdit) ? (
            <AsyncActionButton
              label="Delete list"
              variant="danger-quiet"
              pending={pending === "remove"}
              pendingLabel="Deleting…"
              disabled={pending !== null}
              onClick={() => setAsking(true)}
            />
          ) : null}
        </div>
      </div>
      {asking ? (
        <LeaveGuardDialog
          title="Delete this list?"
          description={`The stories in it do not change.${
            baseline.published ? " Readers will not see the list on them." : ""
          } You cannot undo this.`}
          confirmLabel="Delete list"
          cancelLabel="Keep list"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            void send("remove");
          }}
        />
      ) : null}
    </aside>
  );
}

function StoryListActions({
  draft,
  baseline,
  canPublish,
}: {
  draft: StoryListDraft;
  baseline: Baseline;
  canPublish: boolean;
}) {
  const { dirty, pending, problem, notice, stories, send } = draft;
  const publishable = stories.length >= 2 && (dirty || !baseline.published || baseline.unpublishedChanges);
  return (
    <div className="settings-section-actions">
      <div className="admin-settings-save-note">
        {problem ? (
          <InlineMessage tone="error">
            <p>{problem.text}</p>
            {problem.conflict ? (
              <LoadSavedVersion
                unsaved={dirty}
                draft={{
                  name: draft.name,
                  added: stories.filter((story) => !baseline.ids.includes(story.id)).map((story) => story.title),
                }}
                saved={{ name: baseline.name }}
                onLoad={draft.reload}
              >
                Reload the list
              </LoadSavedVersion>
            ) : null}
          </InlineMessage>
        ) : notice && !dirty ? (
          <InlineMessage tone="success">{notice}</InlineMessage>
        ) : (
          <p>
            {stories.length < 2
              ? "Add two or more stories to publish this list."
              : "Save draft does not change the public site. Publish saves the list and shows it to readers."}
          </p>
        )}
      </div>
      <div className="admin-settings-actions">
        <AsyncActionButton
          type="submit"
          label="Save draft"
          pending={pending === "save"}
          pendingAnnouncement="Saving the draft."
          pendingLabel="Saving…"
          disabled={pending !== null || !dirty}
        />
        {canPublish ? (
          <AsyncActionButton
            type="button"
            variant="primary"
            label="Publish"
            pending={pending === "publish"}
            pendingAnnouncement="Publishing the list."
            pendingLabel="Publishing…"
            disabled={pending !== null || !publishable}
            onClick={() => void send("publish")}
          />
        ) : null}
      </div>
    </div>
  );
}

function StoryListEditor({
  id,
  isNew,
  api,
  lists,
  canEdit,
  canPublish,
  onSaved,
  onRemoved,
}: {
  id: string;
  isNew: boolean;
  api: StoryListsApi;
  lists: readonly StoryListSummary[];
  canEdit: boolean;
  canPublish: boolean;
  onSaved: (list: StoryListSummary) => void;
  onRemoved: (id: string) => void;
}) {
  const draft = useStoryListDraft({ id, isNew, api, onSaved, onRemoved });
  const [announcement, setAnnouncement] = useState("");
  const nameId = useId();
  const { baseline, name, stories, setStories } = draft;

  if (draft.loadError)
    return (
      <div className="story-lists-message">
        <InlineMessage tone="error" title="The list is not available">
          <p>{draft.loadError}</p>
          <Button onClick={draft.reload}>Try again</Button>
        </InlineMessage>
      </div>
    );
  if (!baseline) return <EditorSkeleton rows={lists.find((list) => list.id === id)?.postIds.length ?? 3} />;
  return (
    <Panel className="admin-settings-panel settings-public-panel">
      <div className="panel-heading">
        <div>
          <h2>{name.trim() || "New list"}</h2>
          <p>Readers see a published list on every live story in it.</p>
        </div>
      </div>
      <form
        className="admin-settings-form site-nav-settings settings-section-layout"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (canEdit && draft.dirty) void draft.send("save");
        }}
      >
        <div className="settings-section-fields">
          <p aria-atomic="true" className="sr-only" role="status">
            {announcement}
          </p>
          <fieldset className="settings-card story-lists-card">
            <legend>Name</legend>
            <label className="editor-field-label" htmlFor={nameId}>
              Name of the list
            </label>
            <TextInput
              id={nameId}
              aria-describedby={`${nameId}-help`}
              maxLength={STORY_LIST_NAME_MAX}
              readOnly={!canEdit}
              value={name}
              onChange={(event) => draft.setName(event.target.value)}
            />
            <small className="muted" id={`${nameId}-help`}>
              Readers see this name above the stories.
            </small>
          </fieldset>
          <fieldset className="settings-card story-lists-card">
            <legend>Stories</legend>
            <p className="muted">
              {storyCount(stories.length)}.{" "}
              {canEdit
                ? "Drag to change the order, or use the arrows. Remove takes a story out of this list only."
                : "You can read this list. Your account cannot change it."}
            </p>
            <StoryRows stories={stories} canEdit={canEdit} onChange={setStories} announce={setAnnouncement} />
            {canEdit ? (
              <StorySearch
                api={api}
                listId={id}
                lists={lists}
                storyIds={stories.map((story) => story.id)}
                onAdd={(story) => {
                  setStories([...stories, story]);
                  setAnnouncement(`${story.title} added to this list.`);
                }}
              />
            ) : null}
          </fieldset>
        </div>
        <StoryListInspector draft={draft} baseline={baseline} canEdit={canEdit} canPublish={canPublish} />
        {canEdit ? <StoryListActions draft={draft} baseline={baseline} canPublish={canPublish} /> : null}
      </form>
      <StoryListLeaveGuard id={id} isNew={isNew} draft={draft} canEdit={canEdit} />
    </Panel>
  );
}

const GROUPS = [
  { label: "In use", published: true },
  { label: "Not published", published: false },
] as const;

/** The lists beside the form: a search, a new list, and the lists in use before the others. */
function StoryListOutline({
  lists,
  loading,
  selected,
  newLink,
}: {
  lists: readonly StoryListSummary[];
  loading: boolean;
  selected: string | undefined;
  newLink: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const matching = lists.filter((list) =>
    list.name.toLocaleLowerCase("en-US").includes(query.trim().toLocaleLowerCase("en-US")),
  );
  const note = (list: StoryListSummary) => {
    const count = storyCount(list.postIds.length);
    return !list.published ? `${count} · Draft` : list.unpublishedChanges ? `${count} · Changes not published` : count;
  };
  return (
    <nav className="settings-outline" aria-label="Story lists">
      <EditorFrameHeader scope="panel" title="Lists" />
      <div className="story-lists-tools">
        <label>
          <span className="sr-only">Find a list</span>
          <TextInput
            type="search"
            placeholder="Find a list…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {newLink}
      </div>
      {loading ? (
        <SkeletonRegion label="Loading story lists" className="settings-search-empty">
          <SkeletonText lines={5} />
        </SkeletonRegion>
      ) : null}
      {GROUPS.map((group) => {
        const members = matching.filter((list) => list.published === group.published);
        return members.length ? (
          <div className="settings-outline-group" key={group.label}>
            <h2>{group.label}</h2>
            {members.map((list) => (
              <Link
                key={list.id}
                aria-current={selected === list.id ? "page" : undefined}
                className="settings-outline-item"
                to={storyListsPath(list.id)}
              >
                <span>
                  {list.name}
                  <small>{note(list)}</small>
                </span>
              </Link>
            ))}
          </div>
        ) : null;
      })}
      {query.trim() && lists.length > 0 && !matching.length ? (
        <p className="settings-search-empty">No matching lists.</p>
      ) : null}
    </nav>
  );
}

/** The same lists as one menu, for a narrow screen. */
function StoryListSelector({
  lists,
  loaded,
  value,
  creating,
}: {
  lists: readonly StoryListSummary[];
  loaded: boolean;
  value: string;
  creating: boolean;
}) {
  const navigate = useNavigate();
  return (
    <Select
      id="story-list-selector"
      disabled={!lists.length}
      value={value}
      onChange={(event) => navigate(storyListsPath(event.target.value))}
    >
      {lists.length ? null : <option value="">{loaded ? "No lists yet" : "Loading lists…"}</option>}
      {creating ? <option value="new">New list</option> : null}
      {GROUPS.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {lists
            .filter((list) => list.published === group.published)
            .map((list) => (
              <option key={list.id} value={list.id}>
                {list.name}
              </option>
            ))}
        </optgroup>
      ))}
    </Select>
  );
}

export function StoryListsPage({
  api,
  canEdit,
  canPublish,
}: {
  api: StoryListsApi;
  canEdit: boolean;
  canPublish: boolean;
}) {
  const { listId } = useParams();
  const navigate = useNavigate();
  const [lists, setLists] = useState<StoryListSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [newId, setNewId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    let current = true;
    setError(null);
    readWithRetry(api.list, () => current).then(
      (result) => current && setLists(result.lists),
      (cause) => current && setError(errorText(cause, "Story lists could not be loaded.")),
    );
    return () => {
      current = false;
    };
  }, [api, attempt]);

  const all = lists ?? [];
  const creating = listId === "new";
  const selected = creating ? newId : listId;
  // The page gives the first list its own address, so a save that sorts the lists again cannot change the open one.
  const first = listId ? undefined : (all.find((list) => list.published) ?? all[0])?.id;
  useEffect(() => {
    if (first) navigate(storyListsPath(first), { replace: true });
  }, [first, navigate]);
  const startNew = () => setNewId(crypto.randomUUID());
  const newLink = canEdit ? (
    <Link className="button button-secondary" to={storyListsPath("new")} onClick={creating ? undefined : startNew}>
      New list
    </Link>
  ) : null;

  return (
    <div className="admin-settings">
      <div className="settings-workspace story-lists">
        <StoryListOutline lists={all} loading={lists === null && !error} selected={selected} newLink={newLink} />
        <div className="settings-section-workspace">
          <div className="settings-section-selector">
            <label htmlFor="story-list-selector">Story list</label>
            <StoryListSelector
              lists={all}
              loaded={lists !== null}
              value={creating && !all.some((list) => list.id === newId) ? "new" : (selected ?? "")}
              creating={creating}
            />
            {newLink}
          </div>
          <section className="settings-section-host" aria-label="Selected list" tabIndex={-1}>
            {error ? (
              <div className="story-lists-message">
                <InlineMessage tone="error" title="Story lists are not available">
                  <p>{error}</p>
                  <Button onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
                </InlineMessage>
              </div>
            ) : null}
            {selected ? (
              <StoryListEditor
                key={selected}
                id={selected}
                isNew={creating}
                api={api}
                lists={all}
                canEdit={canEdit}
                canPublish={canPublish}
                onSaved={(saved) =>
                  setLists((current) =>
                    [...(current ?? []).filter((list) => list.id !== saved.id), saved].sort((a, b) =>
                      a.name.localeCompare(b.name, "en-US"),
                    ),
                  )
                }
                onRemoved={(removed) => setLists((current) => (current ?? []).filter((list) => list.id !== removed))}
              />
            ) : lists && !first ? (
              <div className="story-lists-message">
                <EmptyState
                  title="No story lists yet"
                  description="Use a list for a series or a special project. Each story in it shows the full list to readers."
                  action={newLink}
                />
              </div>
            ) : error ? null : (
              <EditorSkeleton rows={3} />
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export function StoryListsRoute() {
  const { principal } = useShell();
  const { getIdToken } = useAuth();
  const api = useMemo<StoryListsApi>(
    () => ({
      list: async () => cmsListStoryLists(await getIdToken()),
      get: async (id) => cmsGetStoryList(await getIdToken(), id),
      change: async (body) => cmsChangeStoryList(await getIdToken(), body),
      search: async (q) => {
        const query = encodeContentQuery({
          ...DEFAULT_CONTENT_QUERY,
          types: ["post"],
          statuses: ["draft", "approved", "scheduled", "published"],
          q,
        });
        const { records, total } = await cmsListContent(await getIdToken(), query);
        const stories = records.slice(0, RESULT_LIMIT).map((record) => ({
          id: record.id,
          title: record.title,
          state: (record.liveSourceVersion ?? 0) > 0 ? ("live" as const) : ("not_live" as const),
        }));
        return { stories, total };
      },
    }),
    [getIdToken],
  );
  return (
    <RequireCapability allowed={canUseContentStudio} notice="Your account cannot use story lists.">
      <StoryListsPage
        api={api}
        canEdit={hasCapability(principal, "content.edit.any")}
        canPublish={hasCapability(principal, "content.publish")}
      />
    </RequireCapability>
  );
}
