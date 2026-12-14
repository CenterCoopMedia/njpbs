// Design prototype for the media library fix round (njpbs #1490). Dev only, never built
// into the admin. It renders proposed layouts inside the real shell with the real
// primitives and tokens, using local fixture data. Pick a screen with ?screen=.
import { StrictMode, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { Principal } from "../../../packages/content-core/src/rbac";
import { ShellLayout } from "../routes/ShellLayout";
import { ShellProvider, type ShellData } from "../routes/ShellContext";
import type { RouteHandle } from "../routes/buildRoutes";
import { WorkspaceBrowseToolbar } from "../components/WorkspaceActions";
import { Icon } from "../components/ui/Icon";
import type { IconName } from "../lib/icon-names";
import { Button, Select, StatusBadge, TextInput, Textarea } from "../components/ui/Primitives";
import { Checkbox } from "../components/ui/Checkbox";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import "../styles.css";
import "../cms-workspace.css";
import "./MediaFixRoundPrototype.css";

const img = (name: string) => new URL(`../../../site/public/brand/spotlight/${name}.jpg`, import.meta.url).href;

const query = new URLSearchParams(window.location.search);
const screen = query.get("screen") ?? "video-viewer";
const state = query.get("state") ?? "";
const dark = query.get("theme") === "dark";

const editor: Principal = {
  id: "ed",
  grants: [{ role: "editor", sections: ["news"], registeredMediaSections: ["news"] }],
};

interface Item {
  id: string;
  name: string;
  kind: "video" | "image";
  poster: string;
  meta: string;
  badge?: ReactNode;
  disabledReason?: string;
}

const VIDEOS: Item[] = [
  { id: "v1", name: "Shore erosion b-roll, Sea Bright", kind: "video", poster: img("energy-environment"), meta: "Video · 02:14 · 1080p" },
  { id: "v2", name: "Budget hearing, Trenton (wide)", kind: "video", poster: img("budget"), meta: "Video · 48:03 · 1080p" },
  { id: "v3", name: "School board interview, Newark", kind: "video", poster: img("education"), meta: "Video · 06:40 · 1080p" },
  { id: "v4", name: "Housing tour, Camden", kind: "video", poster: img("housing"), meta: "Video · 03:12 · 4K" },
  { id: "v5", name: "Clinic opening, Paterson", kind: "video", poster: img("healthcare"), meta: "Video · 01:58 · 1080p" },
  { id: "v6", name: "Port Newark cranes timelapse", kind: "video", poster: img("business"), meta: "Video · 00:45 · 4K" },
  { id: "v7", name: "Statehouse exterior, morning", kind: "video", poster: img("politics"), meta: "Video · 01:10 · 1080p" },
  { id: "v8", name: "Immigration forum, Elizabeth", kind: "video", poster: img("immigration"), meta: "Video · 22:31 · 1080p" },
];

const IMAGES: Item[] = [
  { id: "p1", name: "Marsh and solar field, Cape May", kind: "image", poster: img("energy-environment-02"), meta: "Image · 1920 × 1080 · 612 KB" },
  { id: "p2", name: "Classroom, Jersey City", kind: "image", poster: img("education-02"), meta: "Image · 2400 × 1600 · 1.1 MB" },
  { id: "p3", name: "Trenton budget session", kind: "image", poster: img("budget-02"), meta: "Image · 1920 × 1280 · 744 KB" },
  { id: "p4", name: "Main Street storefronts", kind: "image", poster: img("business-02"), meta: "Image · 2048 × 1365 · 902 KB" },
  { id: "p5", name: "Nurse station, Paterson", kind: "image", poster: img("healthcare-02"), meta: "Image · 1920 × 1080 · 530 KB" },
  { id: "p6", name: "Polling place line, Edison", kind: "image", poster: img("nj-decides"), meta: "Image · 1920 × 1080 · 588 KB" },
  { id: "p7", name: "Courthouse steps, Newark", kind: "image", poster: img("law-public-safety"), meta: "Image · 2400 × 1600 · 1.3 MB" },
  { id: "p8", name: "Community garden, Asbury Park", kind: "image", poster: img("social-issues"), meta: "Image · 1920 × 1280 · 811 KB" },
];

/* ---------- shared pieces ---------- */

function LibraryToolbar({ kind, picker = false }: { kind: "video" | "image"; picker?: boolean }) {
  return (
    <div className="mx-toolbar" role="toolbar" aria-label="Library tools">
      <Button size="compact"><Icon name="filter" /> Filter</Button>
      <Button size="compact"><Icon name="sort" /> Sort: Recently updated</Button>
      <span className="mx-toolbar-spacer" />
      <label className="mx-search">
        <Icon name="search" />
        <input type="search" placeholder={kind === "video" ? "Search videos" : "Search images"} />
      </label>
      {picker ? null : <Button size="compact" variant="ghost">Display</Button>}
      {picker ? null : <Button size="compact" variant="ghost" aria-label="More actions"><Icon name="ellipsis" /></Button>}
      <Button size="compact" variant="primary"><Icon name="upload" /> Upload</Button>
    </div>
  );
}

function MediaTabsRow({ current, showBin = true }: { current: string; showBin?: boolean }) {
  const tabs: [string, IconName, string, string?][] = [
    ["images", "image", "Images", "685"],
    ["videos", "video", "Videos", "470"],
    ["audio", "microphone", "Audio", "12"],
    ["favorites", "heart", "Favorites", "4"],
    ["collections", "folder", "Collections"],
  ];
  if (showBin) tabs.push(["bin", "trash", "Recycle bin", "3"]);
  return (
    <nav className="mx-tabs" aria-label="Media types">
      {tabs.map(([id, icon, label, count]) => (
        <a key={id} href="#" aria-current={id === current ? "page" : undefined} className={id === "bin" ? "mx-tab-end" : undefined}>
          <Icon name={icon} /> {label} {count ? <span className="mx-tab-count">{count}</span> : null}
        </a>
      ))}
    </nav>
  );
}

function Tile({ item, status, selected, onMenu, small = false }: { item: Item; status?: ReactNode; selected?: boolean; onMenu?: ReactNode; small?: boolean }) {
  return (
    <article className={`mx-tile${selected ? " is-selected" : ""}${item.disabledReason ? " is-unavailable" : ""}${small ? " is-small" : ""}`}>
      <div className="mx-tile-media">
        <img src={item.poster} alt="" />
        {item.kind === "video" ? <span className="mx-tile-kind"><Icon name="play" /></span> : null}
        {status}
      </div>
      <div className="mx-tile-body">
        <strong>{item.name}</strong>
        <span>{item.meta}</span>
        {item.badge}
        {item.disabledReason ? <span className="mx-tile-reason"><Icon name="info" /> {item.disabledReason}</span> : null}
      </div>
      <button type="button" className="mx-tile-menu" aria-label={`Actions for ${item.name}`}><Icon name="ellipsis" /></button>
      {onMenu}
    </article>
  );
}

function CardMenu() {
  const rows: [IconName, string, string?][] = [
    ["eye", "Open", "Enter"],
    ["maximize", "Quick Look", "Space"],
    ["link", "Copy link"],
    ["download", "Download"],
    ["heart", "Add to favorites"],
    ["folder-plus", "Add to collection…"],
    ["check-square", "Select", "X"],
  ];
  return (
    <div className="mx-menu" role="menu" aria-label="Item actions">
      {rows.map(([icon, label, key]) => (
        <button key={label} type="button" role="menuitem" className="ui-menu-item">
          <Icon name={icon} /> <span>{label}</span>
          {label === "Download" ? <Icon name="chevron-right" /> : key ? <kbd>{key}</kbd> : null}
        </button>
      ))}
      <hr />
      <button type="button" role="menuitem" className="ui-menu-item ui-menu-item-danger"><Icon name="trash" /> <span>Delete…</span></button>
      <p className="mx-menu-note">Same menu for videos and images</p>
    </div>
  );
}

/** One dock, bottom right of the work area: upload rows and short results stack, never overlap. */
function Dock({ children }: { children: ReactNode }) {
  return <aside className="mx-dock" aria-label="Uploads and messages">{children}</aside>;
}

function Toast({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mx-toast" role="status">
      <Icon name="check" />
      <p>{children}</p>
      {actions}
      <button type="button" className="mx-icon-button" aria-label="Dismiss"><Icon name="close" /></button>
    </div>
  );
}

function Field({ label, children, hint, wide = false }: { label: string; children: ReactNode; hint?: ReactNode; wide?: boolean }) {
  return (
    <label className={`mx-field${wide ? " is-wide" : ""}`}>
      <span className="mx-label">{label}</span>
      {children}
      {hint ? <span className="mx-hint">{hint}</span> : null}
    </label>
  );
}

/* ---------- area 1: video viewer ---------- */

const PASSAGES = [
  ["0:00", "Narrator", "Sea Bright lost another stretch of beach this fall, the third time in five years the town has had to rebuild its dunes."],
  ["0:14", "Mayor Carla Ruiz", "We put the sand back, the storm takes it again. We need the state and the Army Corps at the same table."],
  ["0:31", "Narrator", "Engineers say the seawall protects the road but speeds up erosion on either side of it."],
  ["0:42", "Dr. Amir Patel", "What you see here is the end effect. Water hits the wall, wraps around and scours the beach next door."],
  ["1:05", "Dr. Amir Patel", "A living shoreline with marsh grass and oyster reef slows that water before it reaches the wall."],
  ["1:18", "Narrator", "The state's next round of resilience grants opens in March."],
  ["1:30", "Mayor Carla Ruiz", "We'll apply. But a grant every few years is not a plan."],
] as const;

function Timeline() {
  return (
    <div className="mx-timeline" aria-label="Timeline">
      <div className="mx-timeline-track">
        <span className="mx-range" style={{ left: "31%", width: "27%" }} />
        <span className="mx-played" style={{ width: "36%" }} />
        <span className="mx-playhead" style={{ left: "36%" }} />
        <span className="mx-marker mx-marker-comment" style={{ left: "22%" }} title="Comment at 0:29" />
        <span className="mx-marker mx-marker-comment" style={{ left: "64%" }} title="Comment at 1:26" />
        <span className="mx-marker mx-marker-bookmark" style={{ left: "47%" }} title="Bookmark at 1:03" />
      </div>
      <div className="mx-timeline-legend">
        <span><i className="mx-dot mx-dot-range" /> Range 0:42–1:18</span>
        <span><i className="mx-dot mx-dot-comment" /> 2 comments</span>
        <span><i className="mx-dot mx-dot-bookmark" /> 1 bookmark</span>
        <span className="mx-timeline-time">0:48 / 2:14</span>
      </div>
    </div>
  );
}

function Player({ poster }: { poster: string }) {
  return (
    <div className="mx-player">
      <img src={poster} alt="" />
      <div className="mx-player-controls">
        <button type="button" aria-label="Play"><Icon name="play" /></button>
        <span>0:48</span>
        <span className="mx-player-spacer" />
        <span>1×</span>
        <button type="button" aria-label="Full screen"><Icon name="maximize" /></button>
      </div>
    </div>
  );
}

function RangeTools({ compact }: { compact: boolean }) {
  return (
    <section className="mx-range-tools" aria-labelledby="range-title">
      <header>
        <h3 id="range-title">Clip</h3>
        <span className="mx-hint">Set a range on the timeline, with I and O, or from transcript passages.</span>
      </header>
      <div className="mx-range-row">
        <Field label="In">
          <span className="mx-inline">
            <TextInput controlSize="compact" defaultValue="0:42.0" size={6} />
            <Button size="compact" variant="ghost">Set to playhead</Button>
          </span>
        </Field>
        <Field label="Out">
          <span className="mx-inline">
            <TextInput controlSize="compact" defaultValue="1:18.0" size={6} />
            <Button size="compact" variant="ghost">Set to playhead</Button>
          </span>
        </Field>
        <Field label="Size">
          <Select controlSize="compact" defaultValue="1080"><option value="1080">1080p</option><option>720p</option></Select>
        </Field>
        <Field label="Quality">
          <Select controlSize="compact" defaultValue="high"><option value="high">High</option><option>Standard</option></Select>
        </Field>
      </div>
      <div className="mx-range-actions">
        <span className="mx-hint">0:36 selected</span>
        <span className="mx-toolbar-spacer" />
        <Button size="compact">Save as subclip</Button>
        <Button size="compact">Comment on range</Button>
        <Button size="compact" variant="primary"><Icon name="download" /> Export clip</Button>
      </div>
      {compact ? null : (
        <details className="mx-subclips">
          <summary>Saved subclips (2)</summary>
        </details>
      )}
    </section>
  );
}

function ViewerHeader({ title, meta, kind }: { title: string; meta: string; kind: "video" | "image" }) {
  return (
    <header className="mx-viewer-head">
      <div className="mx-viewer-title">
        <h2>{title}</h2>
        <p>{meta}</p>
      </div>
      <div className="mx-viewer-actions">
        <span className="mx-pager">
          <button type="button" className="mx-icon-button" aria-label="Previous"><Icon name="chevron-left" /></button>
          3 of 470 {kind === "video" ? "videos" : "images"}
          <button type="button" className="mx-icon-button" aria-label="Next"><Icon name="chevron-right" /></button>
        </span>
        <Button size="compact" variant="ghost"><Icon name="heart" /> Favorite</Button>
        <Button size="compact" variant="ghost"><Icon name="link" /> Copy link</Button>
        <Button size="compact"><Icon name="download" /> Download <Icon name="chevron-down" /></Button>
        <Button size="compact" variant="ghost" aria-label="More actions"><Icon name="ellipsis" /></Button>
        <button type="button" className="mx-icon-button" aria-label="Close"><Icon name="close" /></button>
      </div>
    </header>
  );
}

function PaneTabs({ tabs, current }: { tabs: [string, string?][]; current: string }) {
  return (
    <div className="mx-pane-tabs" role="tablist" aria-label="Viewer panels">
      {tabs.map(([label, count]) => (
        <button key={label} type="button" role="tab" aria-selected={label === current} className="control-tab">
          {label} {count ? <span className="mx-tab-count">{count}</span> : null}
        </button>
      ))}
    </div>
  );
}

function TranscriptPane({ empty }: { empty: boolean }) {
  if (empty) {
    return (
      <div className="mx-pane-body mx-transcribe">
        <div className="mx-empty-icon"><Icon name="list" /></div>
        <h3>No transcript yet</h3>
        <p>Transcribe this 2:14 video to search it, correct it and export captions. Most finish in about two minutes. The tray tells you when it is ready.</p>
        <div className="mx-form-grid">
          <Field label="Language"><Select defaultValue="en"><option value="en">English</option><option>Spanish</option></Select></Field>
          <Field label="Speakers"><Select defaultValue="auto"><option value="auto">Detect automatically</option></Select></Field>
          <Field label="Word list" wide hint="Names and places the transcript should spell this way.">
            <TextInput defaultValue="Sea Bright, Carla Ruiz, Army Corps" />
          </Field>
        </div>
        <Button variant="primary">Transcribe video</Button>
        <p className="mx-hint">Captions (VTT, SRT) and transcript files appear here once it is ready.</p>
      </div>
    );
  }
  return (
    <div className="mx-pane-body mx-transcript">
      <div className="mx-transcript-tools" role="toolbar" aria-label="Transcript tools">
        <label className="mx-search mx-search-small"><Icon name="search" /><input type="search" placeholder="Search transcript" /></label>
        <Button size="compact" variant="ghost"><Icon name="pencil" /> Edit</Button>
        <Button size="compact" variant="ghost"><Icon name="users" /> Speakers</Button>
        <Button size="compact" variant="ghost"><Icon name="check-square" /> Select</Button>
        <Button size="compact"><Icon name="download" /> Captions <Icon name="chevron-down" /></Button>
      </div>
      <ol className="mx-passages">
        {PASSAGES.map(([time, speaker, text], index) => (
          <li key={time} className={index === 3 ? "is-current" : index === 4 || index === 3 ? "is-in-range" : undefined}>
            <button type="button" className="mx-time">{time}</button>
            <div>
              <strong>{speaker}</strong>
              <p>{text}</p>
            </div>
          </li>
        ))}
      </ol>
      <footer className="mx-pane-foot">
        <StatusBadge tone="pending">Not reviewed</StatusBadge>
        <span className="mx-hint mx-wide-only">Following playback</span>
        <span className="mx-toolbar-spacer" />
        <Button size="compact" variant="ghost">Timing tools</Button>
        <Button size="compact">Mark reviewed</Button>
      </footer>
    </div>
  );
}

function VideoViewer({ empty, narrow }: { empty: boolean; narrow: boolean }) {
  const video = VIDEOS[0]!;
  return (
    <div className="mx-overlay mx-overlay-full" data-proto-theme={dark ? "dark" : undefined}>
      <section className="mx-viewer" role="dialog" aria-label={video.name}>
        <ViewerHeader title={video.name} meta={`MP4 · 02:14 · 1080p · Uploaded Dec. 12 by Jordan Avery${empty ? "" : " · Transcript ready"}`} kind="video" />
        <div className="mx-viewer-body">
          <div className="mx-stage">
            <Player poster={video.poster} />
            <Timeline />
            <RangeTools compact={narrow} />
          </div>
          <div className="mx-pane">
            <PaneTabs tabs={[["Transcript"], ["Details"], ["Comments", "2"], ["Review"]]} current="Transcript" />
            <TranscriptPane empty={empty} />
          </div>
        </div>
      </section>
    </div>
  );
}

/* ---------- area 2: photo viewer, card menu, delete, bin ---------- */

function PhotoViewer() {
  const photo = IMAGES[0]!;
  return (
    <div className="mx-overlay mx-overlay-full">
      <section className="mx-viewer" role="dialog" aria-label={photo.name}>
        <ViewerHeader title={photo.name} meta="JPG · 1920 × 1080 · 612 KB · Uploaded Dec. 14 by Jordan Avery" kind="image" />
        <div className="mx-viewer-body">
          <div className="mx-stage">
            <div className="mx-photo">
              <img src={photo.poster} alt="" />
              <span className="mx-focal" style={{ left: "58%", top: "42%" }} aria-label="Focal point" />
            </div>
            <div className="mx-stage-bar">
              <Button size="compact" variant="ghost"><Icon name="maximize" /> Fit</Button>
              <Button size="compact" variant="ghost"><Icon name="plus" /> Zoom</Button>
              <Button size="compact" variant="ghost"><Icon name="pin" /> Focal point: set</Button>
              <span className="mx-toolbar-spacer" />
              <span className="mx-hint">Version 2 of 2</span>
              <Button size="compact" variant="ghost"><Icon name="history" /> Versions</Button>
              <Button size="compact"><Icon name="refresh" /> Replace file</Button>
            </div>
            <section className="mx-used" aria-labelledby="used-title">
              <h3 id="used-title">Used in 2 posts</h3>
              <ul>
                <li><a href="#">Shore towns ask the state for a plan, not another grant</a><span className="mx-hint">Lead image · draft</span></li>
                <li><a href="#">Cape May solar field doubles output</a><span className="mx-hint">In story · published Dec. 9</span></li>
              </ul>
            </section>
          </div>
          <div className="mx-pane">
            <PaneTabs tabs={[["Details"], ["Comments", "1"], ["Review"], ["File"]]} current="Details" />
            <div className="mx-pane-body mx-details">
              <div className="mx-form-grid">
                <Field label="Name" wide><TextInput defaultValue={photo.name} /></Field>
                <Field label="Alt text" wide hint="Posts use this alt text unless an editor changes it for one post.">
                  <Textarea rows={2} defaultValue="A tidal creek winds through marsh grass toward a solar array and a wind turbine at dusk." />
                </Field>
                <Field label="Description" wide><Textarea rows={2} defaultValue="Solar field beside the marsh, before the winter storm series." /></Field>
                <Field label="Credit"><TextInput defaultValue="Jordan Avery / NJ PBS" /></Field>
                <Field label="License"><Select defaultValue="staff"><option value="staff">NJ PBS staff</option></Select></Field>
                <Field label="Category"><Select defaultValue="news"><option value="news">News photo</option></Select></Field>
                <Field label="Rights review"><Select defaultValue="ok"><option value="ok">Confirmed</option></Select></Field>
                <Field label="Tags" wide><TextInput defaultValue="shore, marsh, solar, Cape May County" /></Field>
              </div>
            </div>
            <footer className="mx-save-bar">
              <span className="mx-saved"><Icon name="check" /> Saved 2:41 PM</span>
              <span className="mx-toolbar-spacer" />
              <Button>Cancel</Button>
              <Button variant="primary">Save details</Button>
            </footer>
          </div>
        </div>
      </section>
    </div>
  );
}

function LibraryGrid({ items, kind, narrow, firstStatus, menuOn, newIds = [] }: { items: Item[]; kind: "video" | "image"; narrow: boolean; firstStatus?: ReactNode[]; menuOn?: string; newIds?: string[] }) {
  return (
    <div className={`mx-grid${narrow ? " is-narrow" : ""}`}>
      {items.map((item, index) => (
        <Tile
          key={item.id}
          item={item}
          status={firstStatus?.[index]}
          selected={newIds.includes(item.id)}
          onMenu={menuOn === item.id ? <CardMenu /> : undefined}
        />
      ))}
      <span hidden>{kind}</span>
    </div>
  );
}

function LibraryScreen({ tab, narrow }: { tab: "videos" | "images"; narrow: boolean }) {
  const kind = tab === "videos" ? "video" : "image";
  const items = tab === "videos" ? VIDEOS : IMAGES;
  const afterUpload = state === "uploading";
  const afterDelete = state === "deleted";
  const uploads: Item[] = afterUpload
    ? [
        { id: "u1", name: "Storm surge, Long Branch pier", kind: "video", poster: img("more-issues"), meta: "Video · uploading" },
        { id: "u2", name: "Marsh and solar field, Cape May", kind: "image", poster: img("energy-environment-02"), meta: "Image · 1920 × 1080" },
      ]
    : [];
  const shown = afterUpload ? [uploads[0]!, ...items.slice(0, narrow ? 5 : 7)] : afterDelete ? items.slice(1) : items;
  const status = afterUpload
    ? [<span key="s" className="mx-tile-status"><span className="mx-progress"><span style={{ width: "64%" }} /></span>Uploading 64%</span>]
    : undefined;
  return (
    <>
      <WorkspaceBrowseToolbar media>
        <LibraryToolbar kind={kind} />
      </WorkspaceBrowseToolbar>
      <div className="mx-library">
        <MediaTabsRow current={tab} />
        <div className="mx-result-line">
          <span>{tab === "videos" ? "470 videos" : "685 images"}</span>
          {afterUpload ? <span className="mx-hint">New uploads appear first while they process.</span> : null}
        </div>
        <LibraryGrid items={shown} kind={kind} narrow={narrow} firstStatus={status} menuOn={state === "menu" ? "v2" : undefined} newIds={afterUpload ? ["u1"] : []} />
        {afterUpload ? (
          <Dock>
            <section className="mx-tray" aria-label="Uploads">
              <header><strong>Uploads</strong><span className="mx-hint">1 of 2 done</span><span className="mx-toolbar-spacer" /><button type="button" className="mx-icon-button" aria-label="Collapse"><Icon name="chevron-down" /></button></header>
              <ul>
                <li><Icon name="video" /><div><strong>Storm surge, Long Branch pier</strong><span className="mx-progress"><span style={{ width: "64%" }} /></span><span className="mx-hint">1.3 of 2.1 GB · about 2 min left</span></div><Button size="compact" variant="ghost">Cancel</Button></li>
                <li><Icon name="check" /><div><strong>Marsh and solar field, Cape May</strong><span className="mx-hint">Uploaded to Images</span></div><Button size="compact" variant="ghost">Open</Button></li>
                <li className="is-error"><Icon name="info" /><div><strong>empty-clip.mp4</strong><span className="mx-hint">Not uploaded: the file is empty.</span></div><Button size="compact" variant="ghost">Remove</Button></li>
              </ul>
            </section>
          </Dock>
        ) : null}
        {afterDelete ? (
          <Dock>
            <Toast actions={<><Button size="compact" variant="ghost">Undo</Button><Button size="compact" variant="ghost">Open recycle bin</Button></>}>
              “Shore erosion b-roll, Sea Bright” moved to the recycle bin.
            </Toast>
          </Dock>
        ) : null}
        {state === "confirm" ? (
          <div className="mx-overlay">
            <section className="mx-dialog mx-dialog-small" role="alertdialog" aria-labelledby="del-title">
              <h2 id="del-title">Delete “Budget hearing, Trenton (wide)”?</h2>
              <p>It moves to the recycle bin, where you can restore it for 30 days. It is used in 2 posts:</p>
              <ul className="mx-usage"><li>Lawmakers trade budget offers (published)</li><li>What the budget means for schools (draft)</li></ul>
              <footer><Button>Keep video</Button><Button variant="danger">Move to recycle bin</Button></footer>
            </section>
          </div>
        ) : null}
      </div>
    </>
  );
}

function BinScreen({ narrow }: { narrow: boolean }) {
  const rows: [Item, string, string, string][] = [
    [VIDEOS[0]!, "Jordan Avery", "Dec. 14, 3:02 PM", "30 days"],
    [IMAGES[2]!, "Sam Ortiz", "Dec. 13, 11:20 AM", "29 days"],
    [VIDEOS[5]!, "Jordan Avery", "Dec. 2, 9:45 AM", "18 days"],
  ];
  return (
    <>
      <WorkspaceBrowseToolbar media>
        <div className="mx-toolbar" role="toolbar" aria-label="Recycle bin tools">
          <SegmentedControl label="Show" value="all" onChange={() => {}} options={[{ value: "all", label: "All" }, { value: "v", label: "Videos" }, { value: "i", label: "Images" }]} />
          <span className="mx-toolbar-spacer" />
          <label className="mx-search"><Icon name="search" /><input type="search" placeholder="Search the recycle bin" /></label>
        </div>
      </WorkspaceBrowseToolbar>
      <div className="mx-library">
        <MediaTabsRow current="bin" />
        <p className="mx-result-line"><span>3 items · newest first</span><span className="mx-hint">Items are removed for good 30 days after they were deleted.</span></p>
        <table className="mx-bin">
          <thead><tr><th>Item</th>{narrow ? null : <th>Deleted by</th>}<th>Deleted</th><th>Removed in</th><th>Used in</th><th><span className="mx-sr">Actions</span></th></tr></thead>
          <tbody>
            {rows.map(([item, who, when, left]) => (
              <tr key={item.id}>
                <td><span className="mx-bin-item"><img src={item.poster} alt="" /><span><strong>{item.name}</strong><span className="mx-hint">{item.kind === "video" ? "Video" : "Image"}</span></span></span></td>
                {narrow ? null : <td>{who}</td>}
                <td>{when}</td>
                <td>{left}</td>
                <td>{item.id === "v1" ? "2 posts" : "Not used"}</td>
                <td><Button size="compact">Restore</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ---------- area 3: upload ---------- */

function UploadDialog({ narrow }: { narrow: boolean }) {
  const files: [IconName, string, string, "ok" | "error" | "current"][] = [
    ["video", "storm-surge-long-branch.mp4", "Video · 2.1 GB · goes to Videos", "current"],
    ["image", "marsh-solar.jpg", "Image · 4.2 MB · goes to Images", "ok"],
    ["video", "empty-clip.mp4", "This file is empty (0 bytes). Export it again from the source, then add it.", "error"],
  ];
  return (
    <div className="mx-overlay">
      <section className={`mx-dialog mx-upload${narrow ? " is-narrow" : ""}`} role="dialog" aria-labelledby="up-title">
        <header className="mx-dialog-head">
          <h2 id="up-title">Upload media</h2>
          <span className="mx-hint">Videos, images, PDFs and WAV audio. Each file goes to its own tab.</span>
          <span className="mx-toolbar-spacer" />
          <button type="button" className="mx-icon-button" aria-label="Close"><Icon name="close" /></button>
        </header>
        <div className="mx-upload-body">
          <div className="mx-upload-files">
            <div className="mx-drop">
              <Icon name="upload" />
              <p>Drop files here or</p>
              <Button size="compact">Choose files</Button>
            </div>
            <ul>
              {files.map(([icon, name, meta, tone]) => (
                <li key={name} className={`is-${tone}`} aria-current={tone === "current" ? "true" : undefined}>
                  <Icon name={tone === "error" ? "info" : icon} />
                  <span><strong>{name}</strong><span className="mx-hint">{meta}</span></span>
                  <button type="button" className="mx-icon-button" aria-label={`Remove ${name}`}><Icon name="close" /></button>
                </li>
              ))}
            </ul>
            <details className="mx-batch">
              <summary>Same details for every file</summary>
            </details>
          </div>
          <div className="mx-upload-details">
            <h3>storm-surge-long-branch.mp4</h3>
            <div className="mx-form-grid">
              <Field label="Title" wide><TextInput defaultValue="Storm surge, Long Branch pier" /></Field>
              <Field label="Description" wide><Textarea rows={2} defaultValue="" placeholder="What is in this video?" /></Field>
              <Field label="Credit"><TextInput defaultValue="Jordan Avery / NJ PBS" /></Field>
              <Field label="License"><Select defaultValue="staff"><option value="staff">NJ PBS staff</option></Select></Field>
              <Field label="Rights review"><Select defaultValue="pending"><option value="pending">Needs review</option></Select></Field>
              <Field label="Collection"><Select defaultValue=""><option value="">None</option></Select></Field>
              <Field label="Tags" wide><TextInput defaultValue="shore, storm" /></Field>
            </div>
            <Checkbox label="Ask the uploader's editor to check these details" />
          </div>
        </div>
        <footer className="mx-dialog-foot">
          <span className="mx-hint">2 files ready · 1 needs attention</span>
          <span className="mx-toolbar-spacer" />
          <Button>Cancel</Button>
          <Button variant="primary"><Icon name="upload" /> Start upload (2 files)</Button>
        </footer>
      </section>
    </div>
  );
}

/* ---------- area 4: post pickers and crop ---------- */

function PostEditorBackdrop({ children }: { children?: ReactNode }) {
  return (
    <div className="mx-post">
      <article className="mx-post-canvas">
        <p className="mx-hint">News · Draft, not live</p>
        <h1>Shore towns ask the state for a plan, not another grant</h1>
        <p>Sea Bright lost another stretch of beach this fall, the third time in five years the town has had to rebuild its dunes.</p>
        <p>Engineers say the seawall protects the road but speeds up erosion on either side of it. A living shoreline could slow the water first.</p>
      </article>
      <aside className="mx-post-side" aria-label="Post details">
        <h2>Details</h2>
        <section className="mx-lead">
          <h3>Lead media</h3>
          <div className="mx-lead-summary">
            <img src={IMAGES[0]!.poster} alt="" />
            <div>
              <strong>{IMAGES[0]!.name}</strong>
              <span className="mx-hint"><Icon name="check" /> Alt text from the library</span>
              <span className="mx-hint"><Icon name="check" /> Crop from the library focal point</span>
            </div>
          </div>
          <div className="mx-inline">
            <Button size="compact">Change</Button>
            <Button size="compact">Crop and alt text…</Button>
          </div>
        </section>
        <Field label="Caption" wide><Textarea rows={2} defaultValue="The marsh and solar field near Cape May Court House." /></Field>
      </aside>
      {children}
    </div>
  );
}

function PickerDialog({ narrow }: { narrow: boolean }) {
  const videos: Item[] = [
    { ...VIDEOS[0]!, badge: <StatusBadge tone="success">Rights confirmed</StatusBadge> },
    { ...VIDEOS[2]!, badge: <StatusBadge tone="pending">Rights not confirmed</StatusBadge> },
    { ...VIDEOS[3]!, disabledReason: "Web copy processing, ready in about 5 min" },
    { ...VIDEOS[4]!, badge: <StatusBadge tone="success">Rights confirmed</StatusBadge> },
    { ...VIDEOS[6]!, disabledReason: "No 1080p web copy. Open it to make one." },
    { ...VIDEOS[7]!, badge: <StatusBadge tone="success">Rights confirmed</StatusBadge> },
  ];
  const tab = state === "video" ? "video" : "image";
  const items = tab === "video" ? videos : IMAGES.slice(0, 8);
  return (
    <div className="mx-overlay">
      <section className={`mx-dialog mx-picker${narrow ? " is-narrow" : ""}`} role="dialog" aria-labelledby="pick-title">
        <header className="mx-dialog-head">
          <h2 id="pick-title">Choose lead media</h2>
          <SegmentedControl label="Media type" value={tab} onChange={() => {}} options={[{ value: "image", label: "Images", icon: "image" }, { value: "video", label: "Videos", icon: "video" }]} />
          <span className="mx-toolbar-spacer" />
          <button type="button" className="mx-icon-button" aria-label="Close"><Icon name="close" /></button>
        </header>
        <LibraryToolbar kind={tab} picker />
        <p className="mx-result-line">
          <span>{tab === "video" ? "470 videos · 2 not ready to use yet" : "685 images"}</span>
          <span className="mx-hint">Same cards, search and filters as the media library.</span>
        </p>
        <div className={`mx-grid mx-grid-picker${narrow ? " is-narrow" : ""}`}>
          {items.map((item, index) => (
            <Tile key={item.id} item={item} selected={index === 0} small />
          ))}
        </div>
        <footer className="mx-dialog-foot">
          <span className="mx-hint">Selected: {items[0]!.name}</span>
          <span className="mx-toolbar-spacer" />
          <Button>Cancel</Button>
          <Button variant="primary">Use as lead media</Button>
        </footer>
      </section>
    </div>
  );
}

function CropDialog({ narrow }: { narrow: boolean }) {
  return (
    <div className="mx-overlay">
      <section className={`mx-dialog mx-crop${narrow ? " is-narrow" : ""}`} role="dialog" aria-labelledby="crop-title">
        <header className="mx-dialog-head">
          <h2 id="crop-title">Crop and alt text for this post</h2>
          <span className="mx-toolbar-spacer" />
          <button type="button" className="mx-icon-button" aria-label="Close"><Icon name="close" /></button>
        </header>
        <div className="mx-crop-body">
          <div className="mx-crop-stage">
            <div className="mx-crop-image">
              <img src={IMAGES[0]!.poster} alt="" />
              <span className="mx-crop-frame" style={{ left: "16%", top: "12%", width: "72%", height: "72%" }} />
              <span className="mx-focal" style={{ left: "58%", top: "42%" }} />
            </div>
            <div className="mx-crop-previews">
              {["Lead 16:9", "Card 4:3", "Social 1:1"].map((label, index) => (
                <figure key={label} aria-current={index === 0 ? "true" : undefined}>
                  <span className={`mx-crop-thumb mx-ratio-${index}`}><img src={IMAGES[0]!.poster} alt="" /></span>
                  <figcaption>{label}</figcaption>
                </figure>
              ))}
            </div>
          </div>
          <div className="mx-crop-side">
            <SegmentedControl label="Crop source" value="library" onChange={() => {}} options={[{ value: "library", label: "Library focal point" }, { value: "post", label: "Custom for this post" }]} />
            <p className="mx-hint">The library focal point is set on the photo, so every post starts from it. Drag the frame to crop this post only.</p>
            <Field label="Alt text" wide hint="From the library. Edits here apply to this post only.">
              <Textarea rows={3} defaultValue="A tidal creek winds through marsh grass toward a solar array and a wind turbine at dusk." />
            </Field>
            <Checkbox label="Decorative image (no alt text)" />
            <Field label="Caption" wide><Textarea rows={2} defaultValue="The marsh and solar field near Cape May Court House." /></Field>
          </div>
        </div>
        <footer className="mx-dialog-foot">
          <Button variant="ghost">Reset to library</Button>
          <span className="mx-toolbar-spacer" />
          <Button>Cancel</Button>
          <Button variant="primary">Apply</Button>
        </footer>
      </section>
    </div>
  );
}

/* ---------- routing ---------- */

function Screen() {
  const narrow = window.innerWidth < 1200;
  switch (screen) {
    case "video-viewer":
      return (
        <>
          <LibraryScreen tab="videos" narrow={narrow} />
          <VideoViewer empty={state === "empty"} narrow={narrow} />
        </>
      );
    case "photo-viewer":
      return (
        <>
          <LibraryScreen tab="images" narrow={narrow} />
          <PhotoViewer />
        </>
      );
    case "library":
      return <LibraryScreen tab={query.get("tab") === "images" ? "images" : "videos"} narrow={narrow} />;
    case "bin":
      return <BinScreen narrow={narrow} />;
    case "upload":
      return (
        <>
          <LibraryScreen tab="videos" narrow={narrow} />
          <UploadDialog narrow={narrow} />
        </>
      );
    case "picker":
      return <PostEditorBackdrop><PickerDialog narrow={narrow} /></PostEditorBackdrop>;
    case "crop":
      return <PostEditorBackdrop><CropDialog narrow={narrow} /></PostEditorBackdrop>;
    case "post":
      return <PostEditorBackdrop />;
    default:
      return <p>Unknown screen</p>;
  }
}

function App() {
  const post = screen === "picker" || screen === "crop" || screen === "post";
  const path = post ? "/posts-preview" : screen === "bin" ? "/media/recycle-bin" : `/media/${query.get("tab") === "images" || screen === "photo-viewer" ? "images" : "videos"}`;
  const title = post ? "New post" : screen === "bin" ? "Recycle bin" : path.endsWith("images") ? "Images" : "Videos";
  const [router] = useState(() =>
    createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellLayout />,
          children: [{ path: path.slice(1), element: <Screen />, handle: { title, description: "Prototype." } satisfies RouteHandle }],
        },
      ],
      { initialEntries: [path] },
    ),
  );
  const shell: ShellData = {
    principal: editor,
    user: { uid: "ed", email: "editor@example.org", displayName: "Jordan Avery" },
    userDoc: { displayName: "Jordan Avery", email: "editor@example.org" },
    signOut: () => {},
    navigationShares: [],
  };
  return (
    <ShellProvider value={shell}>
      <RouterProvider router={router} />
    </ShellProvider>
  );
}

createRoot(document.getElementById("proto-root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
