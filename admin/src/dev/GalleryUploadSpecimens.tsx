import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import type { Principal } from "../../../packages/content-core/src/rbac";
import { DropOverlay } from "../components/media/DropOverlay";
import { ShellUploadTray } from "../components/media/ShellUploadTray";
import { UploadDialogBody, UploadDialogFrame, useOpenCollection } from "../components/media/UploadDialog";
import { canUploadMedia } from "../lib/access";
import { CONNECTION_FAILED_MESSAGE, type MediaCategoryDefinition } from "../lib/functions";
import { SAVED_BEFORE_STOP_MESSAGE } from "../lib/library-upload";
import { authorizedMediaUploadCategory } from "../lib/media-upload";
import {
  keepFailedUpload,
  newUploadOwner,
  publishUploadQueue,
  resetUploadBatches,
  updateUploadRow,
} from "../lib/upload-batch-store";
import { resetUploadRouter, routeChosenFiles } from "../lib/upload-router";
import {
  closeUploadDialog,
  subscribeUploadDialog,
  uploadDialogRequest,
  type UploadDialogRequest,
} from "../lib/upload-dialog-store";
import { useShell } from "../routes/ShellContext";
import { GALLERY_MEDIA, GALLERY_MEDIA_CATEGORIES } from "./gallery-media-fixtures";
import { GALLERY_COLLECTION_ID, useGalleryMediaTransport } from "./gallery-media-transport";

// The tray specimen seeds the real upload store with rows from a closed upload, as the shell sees
// them after the dialog closes: one image sending, two uploaded (one of them not added to its
// collection), one saved before staff stopped it, and one failed with its file kept.
// The real shell tray and the real library grid read the store, so the grid shows its progress
// card first. Everything is local; nothing is sent.
const GALLERY_UPLOAD_DEFAULTS = {
  credit: "Shore desk",
  license: "",
  collectionId: null,
  optimizeToWebp: true,
};
const GALLERY_OPEN_COLLECTION = { id: GALLERY_COLLECTION_ID, name: "Statehouse reporting package" };

function seedUploadTray() {
  resetUploadBatches();
  const owner = newUploadOwner();
  const audio = GALLERY_MEDIA.find((asset) => asset.kind === "document") ?? GALLERY_MEDIA[1];
  publishUploadQueue(owner, [
    { id: "sending", name: "news-desk.png", status: "uploading", asset: null, kind: "image" },
    { id: "station", name: "station-id.png", status: "succeeded", asset: GALLERY_MEDIA[0], kind: "image" },
    {
      id: "tide",
      name: "tide-report.wav",
      status: "succeeded",
      asset: { ...audio, id: "gallery-tide-report", name: "Tide report", kind: "audio", mimeType: "audio/wav" },
      kind: "audio",
    },
    {
      id: "stopped",
      name: "transit-riders.png",
      status: "succeeded",
      message: SAVED_BEFORE_STOP_MESSAGE,
      asset: GALLERY_MEDIA[0],
      kind: "image",
      savedBeforeStop: { recycle: async () => undefined },
    },
    {
      id: "briefing",
      name: "field-briefing.pdf",
      status: "failed",
      message: CONNECTION_FAILED_MESSAGE,
      asset: null,
      kind: "document",
    },
  ]);
  updateUploadRow(owner, "station", {
    placement: {
      collection: GALLERY_OPEN_COLLECTION,
      state: "failed",
      error: "The server did not answer.",
      retry: () => undefined,
    },
  });
  keepFailedUpload(owner, "briefing", pdf("field-briefing.pdf"), {}, async () => undefined);
  return owner;
}

/** The library with the shell's Uploads tray over it. `library` renders the page around the tray. */
export function MediaUploadTrayGallery({ library }: { library: (tray: ReactNode) => ReactNode }) {
  // The library reads favorites; the fixture transport answers them, so no request leaves the page.
  const installTransport = useGalleryMediaTransport();
  useState(() => void installTransport());
  useState(seedUploadTray);
  return library(<ShellUploadTray />);
}

const PNG_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAGAAAAA2CAIAAAC3LQuFAAAAX0lEQVR42u3QMQ0AAAgDsGnAClbwrwUHfHxNqqCpHg5RIEiQIEGCBAkShCBBggQJEiRIEIIECRIkSJAgQQgSJEiQIEGCBAlCkCBBggQJEiQIQYIECRIkSJAgBAkS9GsBv4Ia9f77rWsAAAAASUVORK5CYII=",
  ),
  (character) => character.charCodeAt(0),
);

function pdf(name: string) {
  return new File(["%PDF-1.4\n", " ".repeat(412_000), "%%EOF\n"], name, { type: "application/pdf", lastModified: 1 });
}

/** A 16-bit mono WAV of 4 s of silence at 44.1 kHz. */
function wav(name: string) {
  const samples = 4 * 44_100;
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (offset: number, value: string) =>
    [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 44_100, true);
  view.setUint32(28, 88_200, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  return new File([view.buffer], name, { type: "audio/wav", lastModified: 1 });
}

// Files a staff member chose at once: an image, a video, a PDF, a WAV and an empty clip. They are
// routed before the dialog mounts, as a drop is, so the list renders with the dialog.
function routeGalleryFiles() {
  resetUploadRouter();
  routeChosenFiles([
    // The picture, then padding after its end chunk, so the row shows a realistic size.
    new File([PNG_BYTES, new Uint8Array(1_840_000)], "statehouse-briefing.png", { type: "image/png", lastModified: 1 }),
    new File([new Uint8Array(2_400_000)], "storm-surge-long-branch.mp4", { type: "video/mp4", lastModified: 1 }),
    pdf("budget-hearing-agenda.pdf"),
    wav("tide-report.wav"),
    new File([], "empty-clip.mp4", { type: "video/mp4", lastModified: 1 }),
  ]);
}

/** The real dialog body in its real frame, with the gallery's categories and fixture transport. */
export function MediaUploadDialogGallery({
  categories,
  principal,
}: {
  categories: readonly MediaCategoryDefinition[];
  principal: Principal;
}) {
  const getIdToken = useGalleryMediaTransport();
  useState(routeGalleryFiles);
  return (
    <MemoryRouter>
      <main className="media-upload-gallery-canvas" />
      <UploadDialogFrame onCancel={() => undefined}>
        <UploadDialogBody
          caller={undefined}
          openCollection={{ collection: GALLERY_OPEN_COLLECTION }}
          defaults={GALLERY_UPLOAD_DEFAULTS}
          onSaveDefaults={async () => undefined}
          categories={categories}
          canUploadCategory={(category) => canUploadMedia(principal, category)}
          defaultCategory={authorizedMediaUploadCategory(principal, categories) ?? ""}
          getIdToken={getIdToken}
          onCloseRequestChange={() => undefined}
          userId="gallery"
          videoSourceId="video-library"
        />
      </UploadDialogFrame>
    </MemoryRouter>
  );
}

function GalleryDropOverlay({ blocked = false }: { blocked?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = host.current?.querySelector(".media-drop-target");
    if (!target) return;
    const event = new Event("dragenter", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: ["Files"], files: [] },
    });
    target.dispatchEvent(event);
  }, []);
  return (
    <div ref={host}>
      <DropOverlay blocked={blocked} canUpload destination="Images" onFiles={() => undefined}>
        <div className="panel media-upload-gallery-results">
          <strong>{blocked ? "Unsaved image details" : "Image library results"}</strong>
          <span>Drag files over this region.</span>
        </div>
      </DropOverlay>
    </div>
  );
}

export function MediaDropOverlayGallery() {
  return (
    <main className="media-upload-gallery-canvas media-upload-overlay-gallery">
      <GalleryDropOverlay />
      <GalleryDropOverlay blocked />
    </main>
  );
}

/**
 * The shell's upload dialog for gallery specimens. The shell's own loader reads the signed-in
 * session and the category registry, which the gallery does not have, so this one supplies the
 * gallery's categories and fixture transport to the same frame and body.
 */
function GalleryUploadDialog({
  request,
  principal,
  userId,
}: {
  request: UploadDialogRequest;
  principal: Principal;
  userId: string;
}) {
  const getIdToken = useGalleryMediaTransport();
  const [requestClose, setRequestClose] = useState<() => void>(() => () => closeUploadDialog());
  const caller = request.caller;
  const takesVideo = !caller || caller.scope === "video";
  const { state: openCollection } = useOpenCollection(request.collectionId, getIdToken);
  if (openCollection.status !== "ready") return null;
  return (
    <UploadDialogFrame onCancel={() => requestClose()}>
      <UploadDialogBody
        caller={caller}
        openCollection={openCollection}
        defaults={GALLERY_UPLOAD_DEFAULTS}
        onSaveDefaults={async () => undefined}
        categories={GALLERY_MEDIA_CATEGORIES}
        canUploadCategory={(category) => canUploadMedia(principal, category)}
        defaultCategory={authorizedMediaUploadCategory(principal, GALLERY_MEDIA_CATEGORIES) ?? ""}
        getIdToken={getIdToken}
        onCloseRequestChange={setRequestClose}
        userId={userId}
        videoSourceId={takesVideo ? (request.videoSourceId ?? "video-library") : null}
      />
    </UploadDialogFrame>
  );
}

/** ShellData.uploadDialog for a specimen that mounts the real ShellLayout. */
export function ShellGalleryUploadDialog({ request }: { request: UploadDialogRequest }) {
  const { principal, user } = useShell();
  return <GalleryUploadDialog request={request} principal={principal} userId={user.uid} />;
}

/** For a library specimen without the shell: opens the dialog when its Upload is pressed. */
export function GalleryUploadDialogHost({ principal, userId }: { principal: Principal; userId: string }) {
  const request = useSyncExternalStore(subscribeUploadDialog, uploadDialogRequest);
  return request ? <GalleryUploadDialog request={request} principal={principal} userId={userId} /> : null;
}
