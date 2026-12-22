import type { ReactNode } from "react";
import { browseSurfaceDescription, browseSurfaceLabel, type BrowseSurface } from "../lib/browse-surface-copy";
import type { EditorSurface } from "../lib/routes";
import { InlineMessage, Panel, TableFrame } from "./ui/Primitives";
import {
  type SkeletonCell,
  SkeletonBlock,
  SkeletonRegion,
  SkeletonTableRows,
  SkeletonText,
  SkeletonThumb,
} from "./ui/Skeleton";
import {
  useWorkspaceFeedbackAvailable,
  WorkspaceActions,
  WorkspaceBrowseToolbar,
  WorkspaceFeedback,
} from "./WorkspaceActions";

// Editor-shaped skeletons. This file stays small and free of editor code, so the content
// route can show it while the editor workspace chunk downloads.

function EditorFieldsShapes() {
  return (
    <div className="editor-skeleton-fields">
      <div className="editor-field">
        <span className="editor-field-label">
          <SkeletonText width={64} />
        </span>
        <SkeletonBlock height="var(--cms-control-height)" radius="control" />
      </div>
      <div className="editor-field">
        <span className="editor-field-label">
          <SkeletonText width={88} />
        </span>
        <SkeletonBlock height={96} radius="control" />
      </div>
      <div className="editor-field">
        <span className="editor-field-label">
          <SkeletonText width={48} />
        </span>
        <SkeletonBlock className="editor-skeleton-body" radius="panel" />
      </div>
    </div>
  );
}

/** A record or page editor's fields while the saved document loads. */
export function EditorFormSkeleton({ label }: { label: string }) {
  return (
    <SkeletonRegion label={label}>
      <EditorFieldsShapes />
    </SkeletonRegion>
  );
}

/** Saved records other than posts show a version band above the editor. Posts name it in the header. */
export function holdsVersionBand(surface: EditorSurface | null): boolean {
  return surface?.kind === "record" && surface.id !== null && surface.record !== "post";
}

/** What a sponsor or newsletter card shows as its public state before any action. */
export const CARD_PUBLICATION_NOTE = {
  title: "Public cards",
  text: "Approve publishes this card. Unpublish or Archive removes it. Draft edits stay private.",
};

/**
 * The version band while a saved record loads, so the editor below it opens in its place.
 * Without the workspace header the band sits inside the editor, so there is no space to hold above it.
 */
export function VersionBandHold({ surface }: { surface: EditorSurface | null }) {
  const headerHoldsBand = useWorkspaceFeedbackAvailable();
  if (!headerHoldsBand || surface?.kind !== "record" || !holdsVersionBand(surface)) return null;
  const card = surface.record === "sponsor" || surface.record === "newsletter";
  return (
    <WorkspaceFeedback>
      <div className="lifecycle-feedback" aria-hidden="true">
        <dl className="lifecycle-version-state">
          <div>
            <dt>Working version</dt>
            <dd>
              <SkeletonText width="9rem" />
            </dd>
          </div>
          <div>
            <dt>Public site</dt>
            <dd>
              {card ? (
                <InlineMessage tone="info" title={CARD_PUBLICATION_NOTE.title}>
                  {CARD_PUBLICATION_NOTE.text}
                </InlineMessage>
              ) : (
                <SkeletonBlock width={109} height={25} radius="round" />
              )}
            </dd>
          </div>
        </dl>
      </div>
    </WorkspaceFeedback>
  );
}

function isBrowseSurface(surface: EditorSurface | null): surface is BrowseSurface {
  return surface?.kind === "page-list" || surface?.kind === "record-list" || surface?.kind === "library";
}

/** All content and Posts load the content library; the other record lists load RecordList. */
function usesContentLibrary(surface: EditorSurface | null): boolean {
  return surface?.kind === "library" || (surface?.kind === "record-list" && surface.record === "post");
}

/** RecordList's headings for a typed record list other than Posts. */
export const RECORD_LIST_HEADINGS = ["Name", "Status", "Last updated", "Actions"];

/** Reserve the accepted visible Edit action followed by its quiet More target. */
function RowActionShapes() {
  return (
    <div className="browse-row-actions">
      <SkeletonBlock width={56} height="var(--cms-control-compact-target)" radius="control" />
      <SkeletonBlock
        width="var(--cms-control-compact-target)"
        height="var(--cms-control-compact-target)"
        radius="control"
      />
    </div>
  );
}

/**
 * A typed record list's columns: the native opening title, metadata and trailing action slot
 * use the loaded classes and compact control height. Use with rowClassName content-index-row
 * inside a record-list content-index container.
 */
export const RECORD_LIST_COLUMNS: SkeletonCell[] = [
  {
    kind: "custom",
    className: "content-title",
    content: (
      <div className="content-index-identity">
        <span className="content-index-title-static">
          <SkeletonText width="12rem" />
        </span>
      </div>
    ),
  },
  { kind: "chip" },
  { kind: "text", width: "60%" },
  { kind: "custom", className: "content-index-actions-cell", content: <RowActionShapes /> },
];

export const EVENT_RECORD_LIST_HEADINGS = ["Name", "Status", "Starts", "Last updated", "Actions"];
export const EVENT_RECORD_LIST_COLUMNS: SkeletonCell[] = [
  ...RECORD_LIST_COLUMNS.slice(0, 2),
  { kind: "text", width: "60%" },
  ...RECORD_LIST_COLUMNS.slice(2),
];

/** RecordList's New control while the list loads, in the loaded actions row. */
// Loaded lists portal their search, sort and create controls into the workspace toolbar above
// the table. These shapes go to the same place with the same layout classes, so the toolbar row
// exists while the list loads and the table does not drop when the controls arrive.
const FIELD_HEIGHT = "var(--cms-field-standard-height)";
const BUTTON_HEIGHT = "var(--cms-control-standard-target)";

export function RecordListCreateShape() {
  return (
    <WorkspaceBrowseToolbar>
      <div className="record-list-actions" aria-hidden="true">
        <SkeletonBlock width={128} height={BUTTON_HEIGHT} radius="control" />
      </div>
    </WorkspaceBrowseToolbar>
  );
}

function PagesDirectoryToolbarShape() {
  return (
    <WorkspaceBrowseToolbar>
      <div className="content-browse-toolbar pages-directory-toolbar" aria-hidden="true">
        <div className="content-browse-search">
          <span className="content-browse-search-control">
            <SkeletonBlock width="100%" height={FIELD_HEIGHT} radius="control" />
          </span>
        </div>
        <p className="pages-directory-count">
          <SkeletonText width="3rem" />
        </p>
      </div>
    </WorkspaceBrowseToolbar>
  );
}

export function ContentLibraryToolbarShape({
  postOnly,
  canCreate,
  canSaveViews = true,
}: {
  postOnly: boolean;
  canCreate: boolean;
  canSaveViews?: boolean;
}) {
  return (
    <WorkspaceBrowseToolbar>
      <div className="content-library-actions" aria-hidden="true">
        {/* The role only selects the loaded row's layout rule; the shapes stay hidden. */}
        <div className="content-library-view-row" role="search">
          <span className="content-library-search">
            <span className="content-browse-search-control">
              <SkeletonBlock width="100%" height={FIELD_HEIGHT} radius="control" />
            </span>
          </span>
          <span className="content-library-sort">
            <SkeletonBlock width="10rem" height={FIELD_HEIGHT} radius="control" />
            <SkeletonBlock width="7.4rem" height={BUTTON_HEIGHT} radius="control" />
          </span>
          <SkeletonBlock className="content-library-filters-shape" height={BUTTON_HEIGHT} radius="control" />
          {canSaveViews ? <SkeletonBlock width="8.2rem" height={BUTTON_HEIGHT} radius="control" /> : null}
        </div>
        {postOnly || !canCreate ? (
          <div className="content-library-primary-actions">
            <SkeletonBlock className="content-library-templates-shape" height={BUTTON_HEIGHT} radius="control" />
          </div>
        ) : null}
      </div>
    </WorkspaceBrowseToolbar>
  );
}

/**
 * The library's create control: its menu button, or New post with its starting-point menu.
 * It must be a direct child of the heading's actions, whose phone rule stacks them.
 */
function CreateControlShape({ postOnly }: { postOnly: boolean }) {
  return (
    <div className={postOnly ? "post-start-choice" : "content-library-create"} aria-hidden="true" data-skeleton="">
      <SkeletonBlock style={{ minWidth: postOnly ? 107 : 102 }} height={BUTTON_HEIGHT} radius="control" />
      {postOnly ? <SkeletonBlock width={42} height={BUTTON_HEIGHT} radius="control" /> : null}
    </div>
  );
}

/** The create control where the loaded list places it, in the browse heading. */
export function ContentLibraryCreateShape({ postOnly }: { postOnly: boolean }) {
  return (
    <WorkspaceActions>
      <CreateControlShape postOnly={postOnly} />
    </WorkspaceActions>
  );
}

/**
 * The library's body: quick views, the result count and the table. `tools` sits where the
 * loaded tools row renders when there is no workspace toolbar to portal into.
 */
export function ContentLibraryBodyShapes({
  contentLabel,
  withSelect,
  postOnly,
  tools,
}: {
  contentLabel: string;
  withSelect: boolean;
  postOnly: boolean;
  tools?: ReactNode;
}) {
  return (
    <>
      <div className="content-library-actions">
        <div
          className="content-library-view-row content-library-views"
          role="group"
          aria-label={`${contentLabel} quick views`}
        >
          {/* The eight fixed views; saved views vary, so none is reserved. */}
          {[86, 176, 160, 90, 130, 135, 140, 135].map((width, index) => (
            <SkeletonBlock key={index} style={{ minWidth: width }} height={BUTTON_HEIGHT} radius="control" />
          ))}
        </div>
      </div>
      {tools}
      <div className="content-library-result-bar">
        <p>
          <SkeletonText width={72} />
        </p>
      </div>
      <ContentLibraryTableShapes withSelect={withSelect} postOnly={postOnly} />
    </>
  );
}

/** A browse list's heading: its fixed title and description, and its create control. */
function BrowseHeadingShape({ surface, canCreate }: { surface: BrowseSurface; canCreate: boolean }) {
  const library = usesContentLibrary(surface);
  return (
    <header className="content-browse-heading">
      <div className="content-browse-heading-copy">
        <div>
          <h1>{browseSurfaceLabel(surface)}</h1>
          <p>{browseSurfaceDescription(surface)}</p>
        </div>
      </div>
      <div className="content-browse-heading-actions">
        {surface.kind === "page-list" && canCreate ? (
          <SkeletonBlock style={{ minWidth: 106 }} height={BUTTON_HEIGHT} radius="control" />
        ) : null}
        {surface.kind === "library" ? (
          <SkeletonBlock style={{ minWidth: 96 }} height={BUTTON_HEIGHT} radius="control" />
        ) : null}
        {library && canCreate ? <CreateControlShape postOnly={surface.kind === "record-list"} /> : null}
      </div>
    </header>
  );
}

/** The content library's headings after the optional Select column. */
const CONTENT_LIBRARY_HEADINGS = ["Name", "Type", "Status", "Assignment", "Last updated", "Actions"];

/** The loaded headings' classes, which set the column widths. */
const CONTENT_LIBRARY_HEADING_CLASSES: Record<string, string> = {
  Select: "content-library-select-cell",
  Type: "content-index-type",
  Status: "content-index-status",
  Assignment: "content-index-assignment",
  "Last updated": "content-index-updated",
  Actions: "content-index-actions-cell",
};

/**
 * The library's thumbnail, title and inline date use their loaded offsets. Commands
 * occupy a separate trailing column.
 */
function ContentNameShape() {
  return (
    <div className="content-index-identity">
      <span className="content-index-title-static">
        <SkeletonThumb size={60} aspectRatio={60 / 44} className="content-row-thumbnail" />
        {/* The title box fits its content, so the lines take fixed widths within the 19rem cell. */}
        <SkeletonText lines={2} width="13rem" lastLineWidth="8rem" />
      </span>
      <span className="content-index-date-inline">
        <SkeletonText lines={2} width="13rem" lastLineWidth="8rem" />
      </span>
    </div>
  );
}

/**
 * The content library's table (All content and Posts) with its loaded headings, row class and
 * cell classes. The library's own loading state and the editor code-load fallback both use it.
 */
export function ContentLibraryTableShapes({ withSelect, postOnly }: { withSelect: boolean; postOnly: boolean }) {
  const headings = withSelect ? ["Select", ...CONTENT_LIBRARY_HEADINGS] : CONTENT_LIBRARY_HEADINGS;
  const columns: SkeletonCell[] = [
    { kind: "custom", className: "content-title", content: <ContentNameShape /> },
    { kind: "text", width: "55%" },
    { kind: "chip" },
    { kind: "text", width: "65%" },
    { kind: "text", width: "70%", className: "content-index-date" },
    { kind: "custom", className: "content-index-actions-cell", content: <RowActionShapes /> },
  ];
  if (withSelect) {
    columns.unshift({
      kind: "custom",
      className: "content-library-select-cell",
      content: <SkeletonBlock width={18} height={18} radius="control" />,
    });
  }
  return (
    // Hidden shapes: the frame must not become a Tab stop when the table overflows.
    <TableFrame className="content-browse-frame" tabIndex={-1}>
      <table className="data-table browse-table content-browse-table">
        <thead>
          <tr>
            {headings.map((heading) => (
              <th scope="col" key={heading} className={CONTENT_LIBRARY_HEADING_CLASSES[heading]}>
                {heading === "Select" ? (
                  <>
                    <span className="sr-only">Select</span>
                    <SkeletonBlock width={18} height={18} radius="control" />
                  </>
                ) : heading === "Actions" ? (
                  <span className="sr-only">Actions</span>
                ) : (
                  heading
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <SkeletonTableRows columns={columns} rows={8} headings={headings} rowClassName="content-index-row" />
        </tbody>
      </table>
    </TableFrame>
  );
}

/**
 * Site pages: the directory's container and table, which become two-column cards on phones.
 * The outer wrapper is the loaded directory's, so its rule that drops the inner frame border matches.
 */
function PagesDirectoryTableShapes() {
  const headings = ["Page", "Area", "Status", "Actions"];
  return (
    <div className="pages-directory content-index">
      <div className="content-library-actions">
        {/* The area filters; areas come from the loaded pages, so five typical ones are shown. */}
        <div
          className="content-library-view-row content-library-views pages-directory-section-views"
          role="group"
          aria-label="Page areas"
        >
          {[79, 95, 69, 73, 66].map((width, index) => (
            <SkeletonBlock key={index} style={{ minWidth: width }} height={BUTTON_HEIGHT} radius="control" />
          ))}
        </div>
      </div>
      <div className="pages-directory-list">
        <PagesDirectoryToolbarShape />
        <TableFrame className="content-browse-frame" tabIndex={-1}>
          <table className="data-table browse-table pages-directory-table content-browse-table">
            <thead>
              <tr>
                {headings.map((heading) => (
                  <th scope="col" key={heading}>
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <SkeletonTableRows
                columns={[
                  { kind: "text", width: "72%", lines: 2 },
                  { kind: "text", width: "55%" },
                  { kind: "chip", width: 88 },
                  { kind: "custom", className: "content-index-actions-cell", content: <RowActionShapes /> },
                ]}
                headings={headings}
                rowClassName="content-index-row"
                rows={8}
              />
            </tbody>
          </table>
        </TableFrame>
      </div>
    </div>
  );
}

/**
 * The content studio's canvas while the editor workspace code downloads: a list surface shows a
 * table, an editor surface shows its fields. The canvas and region classes match the loaded
 * workspace, so its width and padding do not change when the code arrives.
 */
export function ContentStudioSkeleton({
  surface,
  label,
  withSelect = false,
  canCreate = false,
}: {
  surface: EditorSurface | null;
  label: string;
  /** The library shows a Select column when the user can move records to the Recycle bin. */
  withSelect?: boolean;
  /** A typed record list shows its New control when the user can create. */
  canCreate?: boolean;
}) {
  const browse = isBrowseSurface(surface);
  const eventList = surface?.kind === "record-list" && surface.record === "event";
  const recordHeadings = eventList ? EVENT_RECORD_LIST_HEADINGS : RECORD_LIST_HEADINGS;
  const panel = (
    <Panel className={browse ? "editor-canvas content-browse-panel" : "editor-canvas"}>
      <div className={browse ? "editor-form-region content-browse-region" : "editor-form-region"}>
        {surface?.kind === "page-list" ? (
          <PagesDirectoryTableShapes />
        ) : usesContentLibrary(surface) ? (
          <div className="content-library">
            <ContentLibraryBodyShapes
              contentLabel={surface?.kind === "record-list" ? "Posts" : "All content"}
              withSelect={withSelect}
              postOnly={surface?.kind === "record-list"}
              tools={<ContentLibraryToolbarShape postOnly={surface?.kind === "record-list"} canCreate={canCreate} />}
            />
          </div>
        ) : browse ? (
          <div className="record-list content-index">
            {canCreate ? <RecordListCreateShape /> : null}
            <TableFrame tabIndex={-1}>
              <table className="data-table browse-table">
                <thead>
                  <tr>
                    {recordHeadings.map((heading) => (
                      <th scope="col" key={heading}>
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <SkeletonTableRows
                    columns={eventList ? EVENT_RECORD_LIST_COLUMNS : RECORD_LIST_COLUMNS}
                    headings={recordHeadings}
                    rowClassName="content-index-row"
                    rows={8}
                  />
                </tbody>
              </table>
            </TableFrame>
          </div>
        ) : (
          <EditorFieldsShapes />
        )}
      </div>
    </Panel>
  );
  return (
    <SkeletonRegion label={label} className="content-studio">
      <VersionBandHold surface={surface} />
      {browse ? (
        // The loaded browse workspace's frame: its heading sits above the panel.
        <div className="content-studio-layout">
          <BrowseHeadingShape surface={surface} canCreate={canCreate} />
          {panel}
        </div>
      ) : (
        panel
      )}
    </SkeletonRegion>
  );
}
