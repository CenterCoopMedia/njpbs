import { useControlPresentation } from "../context/ControlPresentationContext";
import { Icon } from "../components/ui/Icon";
import { Button, StatusBadge } from "../components/ui/Primitives";
import { Tooltip } from "../components/ui/Tooltip";
import type { MediaCollectionSummary } from "../lib/media-collections";
import "./MediaCollectionsLibrary.css";

function CollectionPin({
  name,
  pinned,
  disabled,
  onClick,
}: {
  name: string;
  pinned: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const presentation = useControlPresentation();
  const label = `${pinned ? "Unpin" : "Pin"} ${name}`;
  const button = (
    <Button
      className="media-collection-card-pin"
      data-presentation={presentation}
      variant="ghost"
      aria-pressed={pinned}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {presentation === "text" ? pinned ? "Unpin" : "Pin" : <Icon name="pin" />}
    </Button>
  );
  return disabled || presentation === "text" ? button : <Tooltip content={label}>{button}</Tooltip>;
}

/** Who can open the collection: its owner, the people it is shared with, or all staff. */
export function CollectionAudienceBadge({ collection }: { collection: MediaCollectionSummary }) {
  const ownerOnly = collection.scope === "private" && !collection.shared;
  return (
    <StatusBadge tone="neutral" icon={ownerOnly ? "lock" : "users"}>
      {ownerOnly ? "Private" : collection.shared ? "Shared" : "All staff"}
    </StatusBadge>
  );
}

/** The folder cards for the top level and for the collections inside one. */
export function MediaCollectionCards({
  records,
  pinIds,
  pinsDisabled,
  onOpen,
  onTogglePin,
}: {
  records: readonly MediaCollectionSummary[];
  pinIds: readonly string[];
  pinsDisabled: boolean;
  onOpen: (collection: MediaCollectionSummary) => void;
  onTogglePin: (collection: MediaCollectionSummary) => void;
}) {
  return (
    <ul className="media-collection-grid">
      {records.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            className="media-collection-card"
            data-color={item.color ?? "slate"}
            onClick={() => onOpen(item)}
          >
            <span className="media-collection-folder-mark" data-color={item.color ?? "slate"} aria-hidden="true">
              <Icon name="folder" />
            </span>
            <span className="media-collection-card-heading">
              <strong>{item.name}</strong>
              <CollectionAudienceBadge collection={item} />
            </span>
            {item.description ? <span className="media-collection-card-description">{item.description}</span> : null}
            {item.itemCount !== undefined ? (
              <span>
                {item.itemCount === 0 ? "Empty" : `${item.itemCount} ${item.itemCount === 1 ? "item" : "items"}`}
              </span>
            ) : item.ownerName !== undefined ? (
              <span>Shared by {item.ownerName ?? "a colleague"}</span>
            ) : null}
          </button>
          <CollectionPin
            name={item.name}
            pinned={pinIds.includes(item.id)}
            disabled={pinsDisabled}
            onClick={() => onTogglePin(item)}
          />
        </li>
      ))}
    </ul>
  );
}
