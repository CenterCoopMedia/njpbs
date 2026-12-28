import type { IconName } from "../components/ui/Icon";
import type { MenuItem } from "../components/ui/Menu";
import type { IconControlId } from "./icon-control-registry";
import { collectionCapError } from "./media-selection";
import { MAX_BULK_IMAGES } from "./source-media-bulk";

// The actions for one media card or a multi-selection (HIG). One list feeds the card's quick-action cluster, the selection bar and
// the context menu, so the menu mirrors every visible action. Unavailable actions carry
// hidden: true and the Menu leaves them out (hidden, not dimmed).
//
// Card menu order, the same for photos and videos (#1490): Open, Quick Look, Copy link, Download,
// Add to favorites, Add to collection…, Select, then Delete… last in danger ink. Photos add Copy
// file address after Copy link; videos add "Show videos uploaded by NAME" after Select. Images and
// Videos support batch favorites for selections of up to 100 items.
//
// Quick Look and Download are offered only when the host passes their flags, so a surface that has
// not wired the action never shows a menu item that does nothing. Delete opens the delete dialog.

export type MediaTileSurface = "images" | "video";
export type MediaTileActionId =
  | "open"
  | "quick-look"
  | "download"
  | "download-web"
  | "favorite"
  | "favorite-add"
  | "favorite-remove"
  | "collect"
  | "move-collection"
  | "remove-collection"
  | "select"
  | "copy-link"
  | "copy-file-address"
  | "uploader"
  | "edit-tags"
  | "edit-selected"
  | "clear-selection"
  | "delete";

export interface MediaTileAction {
  id: MediaTileActionId;
  label: string;
  icon: IconName;
  group: "open" | "organize" | "danger";
  hidden: boolean;
  danger?: boolean;
  /** The ActionControl registry id for actions drawn as icon buttons on the card. */
  registryId?: IconControlId;
  /** Why the bar shows this action disabled; the menu hides it instead. */
  disabledReason?: string;
}

export interface MediaTileActionInput {
  surface: MediaTileSurface;
  name: string;
  favorite: boolean;
  /** False for an archived or unavailable item; favorites are hidden for it. */
  available: boolean;
  selected: boolean;
  /**
   * Images pass canManageMediaMetadata(principal, category); video passes the source's
   * canDelete. Delete opens the delete dialog.
   */
  canDelete: boolean;
  /** Video only. The uploader filter needs a uid. */
  uploader?: { uid?: string; name: string } | null;
  /** The host opens Quick Look. */
  quickLook?: boolean;
  /** The host saves the file with the item view's download action. */
  download?: MediaTileDownload;
  /** Public image file address is available to copy. */
  copyFileAddress?: boolean;
}

/** webCopy adds the smaller web copy beside the original, as the item view's Download menu does. */
export interface MediaTileDownload {
  webCopy: boolean;
}

/** One item's download entries, the same in each list. An item that is not available has none. */
function tileDownloadActions(download: MediaTileDownload | null | undefined): MediaTileAction[] {
  if (!download) return [];
  const original: MediaTileAction = {
    id: "download",
    label: download.webCopy ? "Download original" : "Download",
    icon: "download",
    group: "open",
    hidden: false,
  };
  return download.webCopy
    ? [original, { id: "download-web", label: "Download web copy", icon: "download", group: "open", hidden: false }]
    : [original];
}

/** A selection's Download, the same in each list. The bar shows a reason; the menu leaves it out. */
function selectionDownloadAction(offered: boolean, disabledReason?: string | null): MediaTileAction {
  return {
    id: "download",
    label: "Download",
    icon: "download",
    group: "organize",
    hidden: !offered || Boolean(disabledReason),
    ...(offered && disabledReason ? { disabledReason } : {}),
  };
}

/** The context menu for one card, in menu order, with hidden flags. */
export function mediaTileActions(input: MediaTileActionInput): MediaTileAction[] {
  const video = input.surface === "video";
  const uploader = video && input.uploader?.uid ? input.uploader : null;
  const actions: MediaTileAction[] = [
    { id: "open", label: "Open", icon: video ? "play" : "eye", group: "open", hidden: false },
  ];
  if (input.quickLook)
    actions.push({ id: "quick-look", label: "Quick Look", icon: "image", group: "open", hidden: false });
  actions.push({ id: "copy-link", label: "Copy link", icon: "link", group: "open", hidden: false });
  if (input.copyFileAddress && !video)
    actions.push({ id: "copy-file-address", label: "Copy file address", icon: "link", group: "open", hidden: false });
  actions.push(
    ...tileDownloadActions(input.download),
    {
      id: "favorite",
      label: input.favorite ? "Remove from favorites" : "Add to favorites",
      icon: "heart",
      group: "organize",
      hidden: !input.available,
      registryId: "media-favorite",
    },
    {
      id: "collect",
      label: "Add to collection…",
      icon: "folder-plus",
      group: "organize",
      hidden: false,
      registryId: "media-collect",
    },
    {
      id: "select",
      label: input.selected ? "Deselect" : "Select",
      icon: "check-square",
      group: "organize",
      hidden: false,
      registryId: "media-select",
    },
  );
  if (video)
    actions.push({
      id: "uploader",
      label: `Show videos uploaded by ${input.uploader?.name ?? ""}`,
      icon: "users",
      group: "organize",
      hidden: !uploader,
    });
  actions.push({
    id: "delete",
    label: "Delete…",
    icon: "trash",
    group: "danger",
    hidden: !input.canDelete,
    danger: true,
  });
  return actions;
}

export interface MediaFavoriteTileActionInput {
  available: boolean;
  /** Null for an item that is not available. */
  download: MediaTileDownload | null;
  selected: boolean;
  video: boolean;
}

/** One Favorites card never offers an add-back action after removal. */
export function mediaFavoriteTileActions(input: MediaFavoriteTileActionInput): MediaTileAction[] {
  const remove: MediaTileAction = {
    id: "favorite-remove",
    label: "Remove from favorites",
    icon: "heart-off",
    group: "organize",
    hidden: false,
    registryId: "media-favorite",
  };
  const select: MediaTileAction = {
    id: "select",
    label: input.selected ? "Deselect" : "Select",
    icon: "check-square",
    group: "organize",
    hidden: false,
    registryId: "media-select",
  };
  if (!input.available) return [remove, select];
  return [
    {
      id: "open",
      label: "Open",
      icon: input.video ? "play" : "eye",
      group: "open",
      hidden: false,
    },
    { id: "quick-look", label: "Quick Look", icon: "image", group: "open", hidden: false },
    ...tileDownloadActions(input.download),
    { ...remove, id: "favorite" },
    {
      id: "collect",
      label: "Add to collection…",
      icon: "folder-plus",
      group: "organize",
      hidden: false,
      registryId: "media-collect",
    },
    select,
  ];
}

export interface MediaCollectionTileActionInput {
  available: boolean;
  /** Null for an item that is not available. */
  download: MediaTileDownload | null;
  selected: boolean;
  video: boolean;
}

const moveToCollection: MediaTileAction = {
  id: "move-collection",
  label: "Move to collection…",
  icon: "folder",
  group: "organize",
  hidden: false,
};

/** Collection items can be opened, downloaded, moved or removed, but never added back to their current collection. */
export function mediaCollectionTileActions(input: MediaCollectionTileActionInput): MediaTileAction[] {
  const remove: MediaTileAction = {
    id: "remove-collection",
    label: "Remove from collection",
    icon: "remove",
    group: "organize",
    hidden: false,
  };
  const select: MediaTileAction = {
    id: "select",
    label: input.selected ? "Deselect" : "Select",
    icon: "check-square",
    group: "organize",
    hidden: false,
    registryId: "media-select",
  };
  if (!input.available) return [remove, select];
  return [
    {
      id: "open",
      label: "Open",
      icon: input.video ? "play" : "eye",
      group: "open",
      hidden: false,
    },
    { id: "quick-look", label: "Quick Look", icon: "image", group: "open", hidden: false },
    ...tileDownloadActions(input.download),
    moveToCollection,
    remove,
    select,
  ];
}

/**
 * A menu's actions while the favorite state is unknown or saving: Favorite is left out, since
 * choosing it could do nothing or send a second write. The card's heart stays and says why.
 */
export function settledMenuActions(actions: MediaTileAction[], favoriteSettled: boolean): MediaTileAction[] {
  return favoriteSettled ? actions : actions.filter((action) => action.id !== "favorite");
}

/**
 * Why a locked menu's actions wait. Callers pass only a flag, which covers unsaved details or
 * uploads, a save in progress and an open picker, bulk edit or viewer, so the reason fits each.
 */
export const LOCKED_MENU_REASON = "Finish or close the open task first.";

/**
 * A menu's actions while the page is locked, for example by unsaved details or a save in progress:
 * Open stays, which the leave prompt then guards. Selecting, favoriting, collecting, copying and
 * deleting wait (the images page's dirty-form guard); the menu lists them with the reason.
 */
export function lockedMenuActions(actions: MediaTileAction[], locked: boolean): MediaTileAction[] {
  return locked
    ? actions.map((action) => (action.id === "open" ? action : { ...action, disabledReason: LOCKED_MENU_REASON }))
    : actions;
}

/** The card's always-visible quick actions: the heart and the folder. More opens the menu. */
export function mediaClusterActions(actions: readonly MediaTileAction[]): MediaTileAction[] {
  return actions.filter((action) => !action.hidden && (action.id === "favorite" || action.id === "collect"));
}

/**
 * The menu for a multi-selection, which is also the selection bar's action set. For
 * images and video: one favorite action, Remove when each selected item is a favorite and Add
 * otherwise, or both while a state is not known; Edit selected, when the role can edit; Download,
 * when the host saves the set; then Clear selection. Bulk mode opens only from Edit selected.
 */
export function mediaSelectionActions({
  surface,
  count,
  canEdit,
  allFavorites,
  download = false,
}: {
  surface: MediaTileSurface;
  count: number;
  canEdit: boolean;
  /** Whether each selected item is a favorite. Without an answer, neither action can be ruled out. */
  allFavorites?: boolean;
  download?: boolean;
}): MediaTileAction[] {
  const capError = collectionCapError(count, surface === "video" ? "videos" : "items");
  const bulkCapError =
    surface === "images" && count > MAX_BULK_IMAGES
      ? `Select no more than ${MAX_BULK_IMAGES} items in one batch.`
      : null;
  const favoriteActions: MediaTileAction[] =
    count >= 1 && count <= 100
      ? [
          {
            id: "favorite-add",
            label: "Add to favorites",
            icon: "heart",
            group: "organize",
            hidden: allFavorites === true,
          },
          {
            id: "favorite-remove",
            label: "Remove from favorites",
            icon: "heart-off",
            group: "organize",
            hidden: allFavorites === false,
          },
        ]
      : [];
  return [
    ...favoriteActions,
    {
      id: "collect",
      label: "Add to collection",
      icon: "folder-plus",
      group: "organize",
      hidden: capError !== null,
      ...(capError ? { disabledReason: capError } : {}),
    },
    {
      id: "edit-tags",
      label: "Edit selected",
      icon: "pencil",
      group: "organize",
      hidden: surface !== "images" || !canEdit || bulkCapError !== null,
      ...(bulkCapError ? { disabledReason: bulkCapError } : {}),
    },
    {
      id: "edit-selected",
      label: "Edit selected",
      icon: "pencil",
      group: "organize",
      hidden: surface !== "video" || !canEdit,
    },
    selectionDownloadAction(download),
    { id: "clear-selection", label: "Clear selection", icon: "close", group: "organize", hidden: false },
  ];
}

export interface MediaFavoriteSelectionActionInput {
  count: number;
  allAvailable: boolean;
}

/** Selection actions for mixed Favorites, including unavailable saved references. */
export function mediaFavoriteSelectionActions({
  count,
  allAvailable,
}: MediaFavoriteSelectionActionInput): MediaTileAction[] {
  const favoriteCapError = count > 100 ? "Select no more than 100 favorites in one batch." : null;
  const collectionError =
    collectionCapError(count, "items") ??
    (allAvailable ? null : "Unavailable favorites cannot be added to a collection.");
  return [
    {
      id: "favorite-remove",
      label: "Remove from favorites",
      icon: "heart-off",
      group: "organize",
      hidden: count < 1 || favoriteCapError !== null,
      ...(favoriteCapError ? { disabledReason: favoriteCapError } : {}),
    },
    {
      id: "collect",
      label: "Add to collection",
      icon: "folder-plus",
      group: "organize",
      hidden: count < 1 || collectionError !== null,
      ...(collectionError ? { disabledReason: collectionError } : {}),
    },
    selectionDownloadAction(count > 0, allAvailable ? null : "Unavailable favorites cannot be downloaded."),
    {
      id: "clear-selection",
      label: "Clear selection",
      icon: "close",
      group: "organize",
      hidden: false,
    },
  ];
}

/** One collection membership write moves or removes at most 30 full media references. */
export function mediaCollectionSelectionActions(count: number, allAvailable: boolean): MediaTileAction[] {
  const capError = collectionCapError(count, "items");
  const moveError = capError ?? (allAvailable ? null : "Unavailable items cannot be moved. Remove them instead.");
  return [
    {
      ...moveToCollection,
      label: "Move to collection",
      hidden: count < 1 || moveError !== null,
      ...(moveError ? { disabledReason: moveError } : {}),
    },
    {
      id: "remove-collection",
      label: "Remove from collection",
      icon: "remove",
      group: "organize",
      hidden: count < 1 || capError !== null,
      ...(capError ? { disabledReason: capError } : {}),
    },
    selectionDownloadAction(count > 0, allAvailable ? null : "Unavailable items cannot be downloaded."),
    {
      id: "clear-selection",
      label: "Clear selection",
      icon: "close",
      group: "organize",
      hidden: false,
    },
  ];
}

/** The same selection menu is used by a card's More button and its context menu. */
export function availableSelectionActions(
  actions: readonly MediaTileAction[],
  locked: boolean,
  busy: boolean,
  allowedWhileLocked?: MediaTileActionId,
): MediaTileAction[] {
  if (busy) return [];
  return locked
    ? actions.filter((action) => action.id === "clear-selection" || action.id === allowedWhileLocked)
    : [...actions];
}

/** The bar's actions: every action the menu shows, plus any it hides only because of a cap. */
export function mediaBarActions(actions: readonly MediaTileAction[]): MediaTileAction[] {
  return actions.filter((action) => !action.hidden || action.disabledReason);
}

/** A multi-selection menu is titled "N items"; one card's menu is titled with its name. */
export function mediaMenuTitle(count: number, name: string): string {
  return count > 1 ? `${count} items` : name;
}

/**
 * Menu items for the Menu and ContextMenu primitives; each calls back with its action id. A "..."
 * menu can pass the actions its surface already shows, so that it does not repeat only them.
 */
export function mediaMenuItems(
  actions: readonly MediaTileAction[],
  onSelect: (id: MediaTileActionId) => void,
  shown: readonly MediaTileActionId[] = [],
): MenuItem[] {
  return actions.map((action) => ({
    key: action.id,
    label: action.label,
    icon: action.icon,
    group: action.group,
    ...(action.danger ? { danger: true } : {}),
    ...(action.hidden || shown.includes(action.id) ? { hidden: true } : {}),
    ...(action.disabledReason ? { disabledReason: action.disabledReason } : {}),
    onSelect: () => onSelect(action.id),
  }));
}
