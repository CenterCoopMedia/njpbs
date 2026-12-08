import { useSearchParams } from "react-router";
import type { Principal } from "../../../packages/content-core/src/rbac";
import type { MediaSourceSummary } from "../lib/source-media";
import type { CmsUserDoc } from "../lib/principal";
import { canUseMediaLibrary } from "../lib/access";
import { useMediaCategories } from "../lib/use-media-categories";
import { MediaFavoritesLibrary } from "./MediaFavoritesLibrary";
import { MediaCollectionsLibrary } from "./MediaCollectionsLibrary";
import { SourceMediaLibrary } from "./SourceMediaLibrary";
import { UgcSubmissionsRoute } from "./UgcSubmissionsRoute";
import { VideoRecycleBin } from "../components/VideoRecycleBin";
import { DeferredMediaTransferGuard } from "./MediaRouteLeaveGuards";

interface ExitRiskProps {
  onDiscardVideo: () => void;
}

type MediaSecondarySurfaceProps =
  | { kind: "submissions" }
  | ({
      kind: "favorites";
      principal: Principal;
      userId: string;
      getIdToken: () => Promise<string>;
      videoTransferActive: boolean;
    } & ExitRiskProps)
  | ({
      kind: "collections";
      collectionId: string | null;
      principal: Principal;
      userId: string;
      userDoc: CmsUserDoc | null;
      getIdToken: () => Promise<string>;
      videoTransferActive: boolean;
    } & ExitRiskProps)
  | ({
      kind: "source";
      principal: Principal;
      source: MediaSourceSummary;
      userId: string;
      getIdToken: () => Promise<string>;
      routedLibraryActive: boolean;
      routedRejectedFiles: readonly string[];
      routedUploadRevision: number;
      routedVideoActive: boolean;
      suppressUpload: boolean;
    } & ExitRiskProps);

function FavoritesMediaRoute({
  principal,
  userId,
  getIdToken,
  videoTransferActive,
  onDiscardVideo,
}: Extract<MediaSecondarySurfaceProps, { kind: "favorites" }>) {
  const { state: categoryRegistry } = useMediaCategories();
  return (
    <MediaFavoritesLibrary
      principal={principal}
      userId={userId}
      getIdToken={getIdToken}
      videoTransferActive={videoTransferActive}
      onDiscardVideo={onDiscardVideo}
      categoryRegistry={categoryRegistry}
    />
  );
}

function CollectionsMediaRoute({
  collectionId,
  principal,
  userId,
  userDoc,
  getIdToken,
  videoTransferActive,
  onDiscardVideo,
}: Extract<MediaSecondarySurfaceProps, { kind: "collections" }>) {
  const { state: categoryRegistry } = useMediaCategories(Boolean(collectionId) && canUseMediaLibrary(principal));
  return (
    <MediaCollectionsLibrary
      collectionId={collectionId}
      userId={userId}
      userDoc={userDoc}
      principal={principal}
      categories={categoryRegistry.categories}
      canBrowseImages={canUseMediaLibrary(principal)}
      getIdToken={getIdToken}
      videoTransferActive={videoTransferActive}
      onDiscardVideo={onDiscardVideo}
    />
  );
}

function SourceMediaRoute(props: Extract<MediaSecondarySurfaceProps, { kind: "source" }>) {
  const [params] = useSearchParams();
  if (props.source.canDelete && params.get("bin") === "1") {
    const back = new URLSearchParams(params);
    back.delete("bin");
    return (
      <>
        <VideoRecycleBin sourceId={props.source.id} getIdToken={props.getIdToken} backSearch={back.toString()} />
        <DeferredMediaTransferGuard videoActive={props.routedVideoActive} onDiscardVideo={props.onDiscardVideo} />
      </>
    );
  }
  return (
    <SourceMediaLibrary
      principal={props.principal}
      source={props.source}
      getIdToken={props.getIdToken}
      userId={props.userId}
      routedLibraryActive={props.routedLibraryActive}
      routedRejectedFiles={props.routedRejectedFiles}
      routedUploadRevision={props.routedUploadRevision}
      routedVideoActive={props.routedVideoActive}
      suppressUpload={props.suppressUpload}
      onDiscardVideo={props.onDiscardVideo}
    />
  );
}

export function MediaSecondarySurface(props: MediaSecondarySurfaceProps) {
  if (props.kind === "submissions") return <UgcSubmissionsRoute />;
  if (props.kind === "favorites") return <FavoritesMediaRoute {...props} />;
  if (props.kind === "collections") return <CollectionsMediaRoute {...props} />;
  return <SourceMediaRoute {...props} />;
}
