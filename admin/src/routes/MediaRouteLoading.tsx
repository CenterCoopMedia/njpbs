import { lazyPage } from "../components/PageFileRecovery";
import { LoadingIndicator } from "../components/ui/LoadingIndicator";

type MediaSecondaryModule = typeof import("./MediaSecondaryRoutes");
export type MediaSecondaryLoader = () => Promise<MediaSecondaryModule>;

export function createMediaSecondarySurface(load: MediaSecondaryLoader) {
  return lazyPage(async () => ({ default: (await load()).MediaSecondarySurface }));
}

export function MediaLoading() {
  return (
    <div className="media-loading">
      <LoadingIndicator
        label="Loading media library"
        layout="stack"
        stages={[
          "Asking the CMS for the first page of media",
          "Waiting for the media list",
        ]}
      />
    </div>
  );
}
