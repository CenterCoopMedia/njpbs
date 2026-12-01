import { useSearchParams } from "react-router";
import type { Principal } from "../../../packages/content-core/src/rbac";
import type { MediaSourceSummary } from "../lib/source-media";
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

function SourceMediaRoute(props: Extract<MediaSecondarySurfaceProps, { kind: "source" }>) {
  const [params] = useSearchParams();
  if (props.source.canDelete && params.get("bin") === "1") {
    const back = new URLSearchParams(params);
    back.delete("bin");
    return <>
      <VideoRecycleBin sourceId={props.source.id} getIdToken={props.getIdToken} backSearch={back.toString()} />
      <DeferredMediaTransferGuard videoActive={props.routedVideoActive} onDiscardVideo={props.onDiscardVideo} />
    </>;
  }
  return <SourceMediaLibrary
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
  />;
}

export function MediaSecondarySurface(props: MediaSecondarySurfaceProps) {
  if (props.kind === "submissions") return <UgcSubmissionsRoute />;
  return <SourceMediaRoute {...props} />;
}
