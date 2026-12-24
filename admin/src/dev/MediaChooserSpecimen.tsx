// Gallery specimen for "Choose lead media" (#1490, piece 13). Browser-local fixtures only:
// the image list comes from the caller, and video list requests are answered here.
import { useEffect, useState } from "react";
import type { ListMediaResponse, MediaListQuery } from "../lib/functions";
import type { SourceMediaAssetSummary } from "../lib/source-media";
import { MediaChooserDialog, type MediaChoice, type MediaChoiceType } from "../components/media/MediaChooserDialog";
import { ShellProvider, type ShellData } from "../routes/ShellContext";
import type { Principal } from "../../../packages/content-core/src/rbac";
import { GALLERY_MEDIA, GALLERY_MEDIA_CATEGORIES } from "./gallery-media-fixtures";
import { galleryJsonResponse } from "./gallery-media-transport";

const POSTER = GALLERY_MEDIA.find((asset) => asset.kind === "image")?.url ?? "";

function video(
  id: string,
  name: string,
  state: "ready" | "processing" | "not_prepared",
  rightsStatus: "pending" | "complete",
): SourceMediaAssetSummary {
  return {
    id,
    sourceId: "video-library",
    name,
    description: "",
    originalName: `${id}.mp4`,
    mimeType: "video/mp4",
    kind: "video",
    sizeBytes: 48_000_000,
    durationSeconds: 134,
    width: 1920,
    height: 1080,
    preview: "download_only",
    viewingCopy: state === "ready" ? { state, sizeBytes: 12_000_000 } : { state },
    license: "NJ PBS owned",
    credit: "NJ PBS",
    tags: ["shore"],
    rightsStatus,
    version: 1,
    uploadedBy: { uid: "gallery", name: "Sample editor" },
    createdAt: "2026-12-10T14:00:00.000Z",
    updatedAt: "2026-12-12T14:00:00.000Z",
  } as SourceMediaAssetSummary;
}

const VIDEOS = [
  video("shore-erosion", "Shore erosion b-roll, Sea Bright", "ready", "complete"),
  video("school-board", "School board interview, Newark", "ready", "pending"),
  video("housing-tour", "Housing tour, Camden", "processing", "complete"),
  video("clinic-opening", "Clinic opening, Paterson", "ready", "complete"),
  video("statehouse", "Statehouse exterior, morning", "not_prepared", "complete"),
  video("forum", "Immigration forum, Elizabeth", "ready", "complete"),
];

function useVideoFixture() {
  // Installed once for this isolated specimen document.
  useState(() => {
    const original = window.fetch;
    window.fetch = async (input, init) => {
      if (String(input).endsWith("cmsListSourceMedia")) {
        const request = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          assetId?: string;
          pendingIds?: string[];
        };
        // The first status read finds each processing video ready, as in a picker left open.
        const records = VIDEOS.filter((item) => !request.assetId || item.id === request.assetId)
          .filter((item) => !request.pendingIds || request.pendingIds.includes(item.id))
          .map((item) =>
            (request.pendingIds || request.assetId) && item.viewingCopy?.state === "processing"
              ? { ...item, viewingCopy: { state: "ready" as const, sizeBytes: 12_000_000 } }
              : item,
          );
        if (request.pendingIds) return galleryJsonResponse({ success: true, records });
        return galleryJsonResponse({
          success: true,
          records,
          nextCursor: null,
          hasMore: false,
          total: records.length,
          posters: records
            .filter((item) => item.viewingCopy?.state === "ready")
            .map((item) => ({ assetId: item.id, url: POSTER, expiresAt: "2099-01-01T00:00:00.000Z" })),
        });
      }
      // Favorites answer with nothing starred, so the specimen shows no favorites error.
      if (String(input).endsWith("cmsListMediaFavorites")) {
        const request = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { refs?: unknown[] };
        return galleryJsonResponse({
          success: true,
          states: (request.refs ?? []).map((ref) => ({ ref, favorite: false })),
        });
      }
      return original(input, init);
    };
  });
}

const editor: Principal = {
  id: "ed",
  grants: [{ role: "editor", sections: ["news"], registeredMediaSections: ["news"] }],
};

const shell: ShellData = {
  principal: editor,
  user: { uid: "gallery", email: "editor@example.org", displayName: "Sample editor" },
  userDoc: null,
  signOut: () => {},
  getIdToken: async () => "local-gallery-fixture",
};

export function MediaChooserSpecimen({
  loadMedia,
  initialType = "image",
}: {
  loadMedia: (query: MediaListQuery) => Promise<ListMediaResponse>;
  initialType?: MediaChoiceType;
}) {
  useVideoFixture();
  const [open, setOpen] = useState(true);
  const [choice, setChoice] = useState<MediaChoice | null>(null);
  useEffect(() => setOpen(true), []);
  return (
    <ShellProvider value={shell}>
      <button className="button button-primary" type="button" onClick={() => setOpen(true)}>
        Choose lead media
      </button>
      <p role="status">{choice ? `Chosen: ${choice.asset.name}` : ""}</p>
      <MediaChooserDialog
        open={open}
        title="Choose lead media"
        confirmLabel="Use as lead media"
        types={["image", "video"]}
        initialType={initialType}
        loadMedia={loadMedia}
        categories={GALLERY_MEDIA_CATEGORIES}
        onClose={() => setOpen(false)}
        onChoose={setChoice}
      />
    </ShellProvider>
  );
}
