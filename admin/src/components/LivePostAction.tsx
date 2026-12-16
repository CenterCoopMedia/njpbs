import { useControlSize } from "../context/ControlSizingContext";
import { useControlPresentation } from "../context/ControlPresentationContext";
import { usePublicContentRoute } from "../context/PublicContentStatusContext";
import { publicSiteUrl } from "../lib/dev-origins";
import { EditorActionSlot } from "./EditorActions";
import { Icon } from "./ui/Icon";
import { buttonClassName } from "./ui/Primitives";

/**
 * View live post. While the public site check is pending for a post that says it is live, the
 * action holds its place hidden, so the editor's actions do not grow when the check ends.
 */
export function LivePostAction({ documentId, expectLive }: { documentId: string; expectLive: boolean }) {
  const route = usePublicContentRoute("cmsPosts", documentId);
  const size = useControlSize() ?? "legacy";
  const iconPresentation = useControlPresentation() === "icons";
  if (route === null || (route === undefined && !expectLive)) return null;
  const label = (
    <>
      <Icon name="external-link" />
      <span className={iconPresentation ? "button-compact-label" : undefined}>View live post</span>
    </>
  );
  return (
    <EditorActionSlot group="preview">
      {route ? (
        <a
          aria-label="View live post (opens in a new tab)"
          className={buttonClassName("ghost", size)}
          href={publicSiteUrl(route.path)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {label}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : (
        <span className={buttonClassName("ghost", size)} style={{ visibility: "hidden" }} aria-hidden="true">
          {label}
        </span>
      )}
    </EditorActionSlot>
  );
}
