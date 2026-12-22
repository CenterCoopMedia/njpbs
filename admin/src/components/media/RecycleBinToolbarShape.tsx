import { WorkspaceBrowseToolbar } from "../WorkspaceActions";
import { SkeletonBlock } from "../ui/Skeleton";
import "./RecycleBinToolbar.css";

/**
 * The recycle bin toolbar's loading shape. It holds the shell's toolbar row while the bin's page file
 * loads, so the page below does not move. On a phone the types and the search each take a row.
 */
export function RecycleBinToolbarShape({ types }: { types: boolean }) {
  return (
    <WorkspaceBrowseToolbar media>
      <div className="recycle-bin-toolbar" aria-hidden="true" data-skeleton="">
        {types ? (
          <SkeletonBlock
            className="recycle-bin-toolbar-types"
            height="var(--cms-control-standard-target)"
            radius="control"
          />
        ) : null}
        <SkeletonBlock
          className="recycle-bin-toolbar-search"
          height="var(--cms-field-standard-height)"
          radius="control"
        />
      </div>
    </WorkspaceBrowseToolbar>
  );
}
