import type { ReactNode } from "react";
import { AssetImage } from "../ui/AssetImage";
import { Icon, type IconName } from "../ui/Icon";
import { Button, StatusBadge } from "../ui/Primitives";

export const ITEM_ICONS = { image: "image", document: "page", audio: "microphone", video: "video" } as const;

/** One comment or alert as a record row: its picture or type icon, its facts, and its action. */
export function CommentRecord({
  icon,
  thumbnail = null,
  title,
  isNew = false,
  clear,
  children,
}: {
  icon: IconName;
  thumbnail?: string | null;
  title: ReactNode;
  isNew?: boolean;
  clear?: { label: string; pending: boolean; onClear: () => void };
  children: ReactNode;
}) {
  const fallback = <Icon name={icon} />;
  return (
    <li className="layout-record">
      <span className="layout-record-mark" aria-hidden="true">
        {thumbnail ? (
          <AssetImage src={thumbnail} alt="" loading="lazy" decoding="async" fallback={fallback} />
        ) : (
          fallback
        )}
      </span>
      <div className="layout-record-facts">
        <strong>
          {title}{" "}
          {isNew ? (
            <StatusBadge tone="brand" icon={null}>
              New
            </StatusBadge>
          ) : null}
        </strong>
        {children}
      </div>
      {clear ? (
        <div className="layout-record-actions">
          <Button
            variant="ghost"
            aria-disabled={clear.pending}
            aria-label={clear.label}
            title="Clear"
            onClick={clear.onClear}
          >
            <Icon name="check" />
            <span className="media-comment-clear-label">Clear</span>
          </Button>
        </div>
      ) : null}
    </li>
  );
}
