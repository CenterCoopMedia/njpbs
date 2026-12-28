import { describe, expect, it } from "vitest";
import {
  mediaBarActions,
  mediaClusterActions,
  mediaCollectionSelectionActions,
  mediaCollectionTileActions,
  mediaFavoriteSelectionActions,
  mediaFavoriteTileActions,
  mediaMenuItems,
  mediaMenuTitle,
  mediaSelectionActions,
  mediaTileActions,
  LOCKED_MENU_REASON,
  lockedMenuActions,
  settledMenuActions,
  type MediaTileActionInput,
} from "../src/lib/media-tile-actions";

const image = (overrides: Partial<MediaTileActionInput> = {}): MediaTileActionInput => ({
  surface: "images", name: "Sunset over Newark", favorite: false, available: true,
  selected: false, canDelete: true, ...overrides,
});
const video = (overrides: Partial<MediaTileActionInput> = {}): MediaTileActionInput => ({
  surface: "video", name: "Studio B walkthrough", favorite: false, available: true,
  selected: false, canDelete: true, uploader: { uid: "u1", name: "Pat Lee" }, ...overrides,
});
const visible = (input: MediaTileActionInput) => mediaTileActions(input).filter((action) => !action.hidden);
const labels = (input: MediaTileActionInput) => visible(input).map((action) => action.label);

describe("media tile actions", () => {
  it("offers a separate file address only for images with a public address", () => {
    expect(labels(image({ copyFileAddress: true }))).toContain("Copy file address");
    expect(labels(image())).not.toContain("Copy file address");
    expect(labels(video({ copyFileAddress: true }))).not.toContain("Copy file address");
  });

  it("images, one item: Open, Copy link, Add to favorites or Remove from favorites, Add to collection…, Select or Deselect, Delete… last in danger", () => {
    expect(labels(image())).toEqual([
      "Open", "Copy link", "Add to favorites", "Add to collection…", "Select", "Delete…",
    ]);
    expect(labels(image({ favorite: true, selected: true }))).toEqual([
      "Open", "Copy link", "Remove from favorites", "Add to collection…", "Deselect", "Delete…",
    ]);
    const actions = visible(image());
    expect(actions.at(-1)).toMatchObject({ id: "delete", danger: true, group: "danger" });
    expect(actions.filter((action) => action.danger)).toHaveLength(1);
  });

  it("hides Delete without canManageMediaMetadata and hides favorites for an unavailable item", () => {
    expect(labels(image({ canDelete: false }))).not.toContain("Delete…");
    expect(mediaTileActions(image({ canDelete: false })).find((action) => action.id === "delete")?.hidden).toBe(true);
    expect(labels(image({ available: false }))).toEqual([
      "Open", "Copy link", "Add to collection…", "Select", "Delete…",
    ]);
  });

  it("video: the photo order, with Show videos uploaded by NAME only with an uploader uid and Delete only with canDelete (F-48)", () => {
    expect(labels(video())).toEqual([
      "Open", "Copy link", "Add to favorites", "Add to collection…", "Select", "Show videos uploaded by Pat Lee", "Delete…",
    ]);
    expect(labels(video({ uploader: { name: "Pat Lee" } }))).not.toContain("Show videos uploaded by Pat Lee");
    expect(labels(video({ uploader: null }))).toEqual([
      "Open", "Copy link", "Add to favorites", "Add to collection…", "Select", "Delete…",
    ]);
    expect(labels(video({ canDelete: false }))).not.toContain("Delete…");
  });

  it("gives an available Favorite open, Quick Look, Download, removal, collection and selection actions", () => {
    expect(mediaFavoriteTileActions({ available: true, download: { webCopy: false }, selected: false, video: false }))
      .toMatchObject([
        { id: "open", label: "Open", hidden: false },
        { id: "quick-look", label: "Quick Look", hidden: false },
        { id: "download", label: "Download", group: "open", hidden: false },
        { id: "favorite", label: "Remove from favorites", hidden: false },
        { id: "collect", label: "Add to collection…", hidden: false },
        { id: "select", label: "Select", hidden: false },
      ]);
    expect(mediaFavoriteTileActions({ available: true, download: { webCopy: true }, selected: true, video: true }))
      .toMatchObject([
        { id: "open", label: "Open" },
        { id: "quick-look" },
        { id: "download", label: "Download original", group: "open" },
        { id: "download-web", label: "Download web copy", group: "open" },
        { id: "favorite" },
        { id: "collect" },
        { id: "select", label: "Deselect" },
      ]);
  });

  it("gives an unavailable Favorite removal and selection only, without an add-back action", () => {
    const actions = mediaFavoriteTileActions({ available: false, download: null, selected: false, video: true });
    expect(actions.map(action => [action.id, action.label])).toEqual([
      ["favorite-remove", "Remove from favorites"],
      ["select", "Select"],
    ]);
    expect(actions.map(action => action.id)).not.toContain("favorite");
    expect(actions.map(action => action.id)).not.toContain("collect");
    expect(actions.map(action => action.id)).not.toContain("open");
  });

  it("gives available collection items open, Quick Look, Download, move, removal and selection only", () => {
    expect(mediaCollectionTileActions({ available: true, download: { webCopy: false }, selected: false, video: false }))
      .toMatchObject([
        { id: "open", label: "Open", hidden: false },
        { id: "quick-look", label: "Quick Look", hidden: false },
        { id: "download", label: "Download", group: "open", hidden: false },
        { id: "move-collection", label: "Move to collection…", hidden: false },
        { id: "remove-collection", label: "Remove from collection", hidden: false },
        { id: "select", label: "Select", hidden: false },
      ]);
    const videoActions = mediaCollectionTileActions({ available: true, download: { webCopy: true }, selected: true, video: true });
    expect(videoActions).toMatchObject([
      { id: "open", label: "Open" },
      { id: "quick-look" },
      { id: "download", label: "Download original", group: "open" },
      { id: "download-web", label: "Download web copy", group: "open" },
      { id: "move-collection" },
      { id: "remove-collection" },
      { id: "select", label: "Deselect" },
    ]);
    expect(videoActions.map(action => action.id)).not.toContain("collect");
    expect(videoActions.map(action => action.id)).not.toContain("delete");
  });

  it("gives unavailable collection items removal and selection without open or preview", () => {
    const actions = mediaCollectionTileActions({ available: false, download: null, selected: false, video: true });
    expect(actions.map(action => [action.id, action.label])).toEqual([
      ["remove-collection", "Remove from collection"],
      ["select", "Select"],
    ]);
    expect(actions.map(action => action.id)).not.toContain("open");
    expect(actions.map(action => action.id)).not.toContain("quick-look");
    expect(actions.map(action => action.id)).not.toContain("collect");
    expect(actions.map(action => action.id)).not.toContain("delete");
  });

  it("every cluster and bar action appears in the menu", () => {
    for (const input of [image(), image({ favorite: true }), video(), video({ available: false })]) {
      const menu = visible(input).map((action) => action.id);
      const cluster = mediaClusterActions(mediaTileActions(input));
      expect(cluster.length).toBeGreaterThan(0);
      for (const action of cluster) expect(menu).toContain(action.id);
      // The cluster is the heart and the folder, each with its always-icon registry id.
      expect(cluster.every((action) => action.registryId === "media-favorite" || action.registryId === "media-collect")).toBe(true);
    }
    for (const [surface, canEdit] of [["images", false], ["video", true], ["video", false]] as const) {
      const menu = mediaSelectionActions({ surface, count: 12, canEdit });
      const shown = menu.filter((action) => !action.hidden).map((action) => action.id);
      for (const action of mediaBarActions(menu)) expect(shown).toContain(action.id);
    }
  });

  it("a multi-selection menu is titled N items", () => {
    expect(mediaMenuTitle(12, "Sunset over Newark")).toBe("12 items");
    expect(mediaMenuTitle(1, "Sunset over Newark")).toBe("Sunset over Newark");
  });

  it("offers image and video batch favorites and keeps the existing collection and edit caps", () => {
    const images = mediaSelectionActions({ surface: "images", count: 12, canEdit: false });
    expect(images.filter((action) => !action.hidden).map((action) => action.label)).toEqual(["Add to favorites", "Remove from favorites", "Add to collection", "Clear selection"]);
    const videos = mediaSelectionActions({ surface: "video", count: 12, canEdit: true });
    expect(videos.filter((action) => !action.hidden).map((action) => action.label)).toEqual(["Add to favorites", "Remove from favorites", "Add to collection", "Edit selected", "Clear selection"]);
    expect(videos.filter((action) => action.id.startsWith("favorite"))).toHaveLength(2);
    expect(mediaSelectionActions({ surface: "video", count: 12, canEdit: false }).find((action) => action.id === "edit-selected")?.hidden).toBe(true);
    // Over the collection limit the menu hides Add to collection; the bar shows it disabled with the reason.
    const over = mediaSelectionActions({ surface: "images", count: 31, canEdit: false });
    const collect = over.find((action) => action.id === "collect");
    expect(collect).toMatchObject({ hidden: true, disabledReason: "Select no more than 30 items for one collection change." });
    expect(mediaBarActions(over).map((action) => action.id)).toContain("collect");
    const overBulk = mediaSelectionActions({ surface: "images", count: 101, canEdit: true });
    expect(overBulk.find((action) => action.id === "edit-tags")).toMatchObject({
      hidden: true,
      disabledReason: "Select no more than 100 items in one batch.",
    });
    expect(mediaMenuItems(overBulk, () => {}).find((item) => item.key === "edit-tags")?.hidden).toBe(true);
  });

  it("offers one favorite action in the menu and the bar once each state is known", () => {
    for (const surface of ["images", "video"] as const) {
      for (const [allFavorites, expected] of [[true, "favorite-remove"], [false, "favorite-add"]] as const) {
        const actions = mediaSelectionActions({ surface, count: 12, canEdit: true, allFavorites });
        for (const shown of [actions.filter((action) => !action.hidden), mediaBarActions(actions)])
          expect(shown.map((action) => action.id).filter((id) => id.startsWith("favorite"))).toEqual([expected]);
      }
    }
  });

  it("includes batch favorites only for image selections of 1 through 100, in both menu and bar", () => {
    for (const count of [0, 1, 100, 101]) {
      const actions = mediaSelectionActions({ surface: "images", count, canEdit: true });
      const expected = count >= 1 && count <= 100 ? ["favorite-add", "favorite-remove"] : [];
      for (const items of [actions, mediaBarActions(actions)]) {
        const favorites = items.filter(action => action.id.startsWith("favorite"));
        expect(favorites.map(action => action.id)).toEqual(expected);
        for (const action of favorites) {
          expect(action.hidden).toBe(false);
          expect(action.disabledReason).toBeUndefined();
        }
      }
    }
  });

  it("offers bounded Favorites selection removal, collection, Download and clear actions", () => {
    const available = mediaFavoriteSelectionActions({ count: 30, allAvailable: true });
    expect(available.filter(action => !action.hidden).map(action => action.id)).toEqual([
      "favorite-remove", "collect", "download", "clear-selection",
    ]);

    const unavailable = mediaFavoriteSelectionActions({ count: 2, allAvailable: false });
    expect(unavailable.find(action => action.id === "collect")).toMatchObject({
      hidden: true,
      disabledReason: "Unavailable favorites cannot be added to a collection.",
    });
    expect(unavailable.find(action => action.id === "download")).toMatchObject({
      hidden: true, disabledReason: "Unavailable favorites cannot be downloaded.",
    });
    expect(unavailable.find(action => action.id === "favorite-remove")?.hidden).toBe(false);
    expect(mediaBarActions(unavailable).map(action => action.id)).toEqual([
      "favorite-remove", "collect", "download", "clear-selection",
    ]);
  });

  it("keeps Favorites cap messages in the selection bar while hiding capped menu actions", () => {
    expect(mediaFavoriteSelectionActions({ count: 100, allAvailable: true })
      .find(action => action.id === "favorite-remove")?.hidden).toBe(false);

    const overCollectionCap = mediaFavoriteSelectionActions({ count: 31, allAvailable: true });
    expect(overCollectionCap.find(action => action.id === "collect")).toMatchObject({
      hidden: true,
      disabledReason: "Select no more than 30 items for one collection change.",
    });
    expect(overCollectionCap.find(action => action.id === "favorite-remove")?.hidden).toBe(false);

    const overFavoriteCap = mediaFavoriteSelectionActions({ count: 101, allAvailable: true });
    expect(overFavoriteCap.find(action => action.id === "favorite-remove")).toMatchObject({
      hidden: true,
      disabledReason: "Select no more than 100 favorites in one batch.",
    });
    expect(mediaBarActions(overFavoriteCap).map(action => action.id)).toEqual([
      "favorite-remove", "collect", "download", "clear-selection",
    ]);

    const empty = mediaFavoriteSelectionActions({ count: 0, allAvailable: true });
    expect(mediaBarActions(empty).map(action => action.id)).toEqual(["clear-selection"]);
  });

  it("offers bounded collection move and removal, Download and a clear action without add or delete", () => {
    const bounded = mediaCollectionSelectionActions(30, true);
    expect(mediaCollectionSelectionActions(2, false).find(action => action.id === "move-collection")).toMatchObject({
      hidden: true, disabledReason: "Unavailable items cannot be moved. Remove them instead.",
    });
    expect(mediaCollectionSelectionActions(2, false).find(action => action.id === "download")).toMatchObject({
      hidden: true, disabledReason: "Unavailable items cannot be downloaded.",
    });
    expect(bounded.filter(action => !action.hidden).map(action => action.id)).toEqual([
      "move-collection", "remove-collection", "download", "clear-selection",
    ]);
    expect(bounded.map(action => action.id)).not.toContain("collect");
    expect(bounded.map(action => action.id)).not.toContain("delete");

    const over = mediaCollectionSelectionActions(31, true);
    expect(over.find(action => action.id === "remove-collection")).toMatchObject({
      hidden: true,
      disabledReason: "Select no more than 30 items for one collection change.",
    });
    expect(mediaBarActions(over).map(action => action.id)).toEqual([
      "move-collection", "remove-collection", "download", "clear-selection",
    ]);
    expect(mediaBarActions(mediaCollectionSelectionActions(0, true)).map(action => action.id))
      .toEqual(["clear-selection"]);
  });

  it("a menu leaves Favorite out until the favorite state is loaded and not saving", () => {
    const actions = mediaTileActions(image());
    expect(settledMenuActions(actions, true)).toBe(actions);
    expect(settledMenuActions(actions, false).map((action) => action.id)).toEqual([
      "open", "copy-link", "collect", "select", "delete",
    ]);
  });

  it("keeps Open and lists the other actions with a reason while details or an upload hold unsaved work", () => {
    const actions = mediaTileActions(image());
    expect(lockedMenuActions(actions, false)).toBe(actions);
    const locked = lockedMenuActions(actions, true);
    expect(locked.map((action) => action.id)).toEqual(actions.map((action) => action.id));
    expect(locked.filter((action) => !action.disabledReason).map((action) => action.id)).toEqual(["open"]);
    expect(new Set(locked.flatMap((action) => action.disabledReason ?? []))).toEqual(new Set([LOCKED_MENU_REASON]));
    const items = mediaMenuItems(locked, () => {});
    expect(items.find((item) => item.key === "copy-link")?.disabledReason).toBe(LOCKED_MENU_REASON);
  });

  it("Quick Look follows Open, then Copy link and Copy file address, then Download, the same for photos and videos", () => {
    expect(labels(image({ quickLook: true, copyFileAddress: true }))).toEqual([
      "Open", "Quick Look", "Copy link", "Copy file address", "Add to favorites", "Add to collection…", "Select", "Delete…",
    ]);
    expect(labels(video({ quickLook: true }))).toEqual([
      "Open", "Quick Look", "Copy link", "Add to favorites", "Add to collection…", "Select", "Show videos uploaded by Pat Lee", "Delete…",
    ]);
    // Photos open in the full-size viewer, so there is no second Open full size item (F-12).
    expect(mediaTileActions(image({ quickLook: true })).map((action) => action.id)).not.toContain("open-full-size");
    // A surface that has not wired Quick Look shows none, so no menu item leads nowhere.
    expect(mediaTileActions(image()).map((action) => action.id)).not.toContain("quick-look");
  });

  it("Download follows the links, with the web copy beside the original where one exists", () => {
    expect(labels(image({ download: { webCopy: false } }))).toEqual([
      "Open", "Copy link", "Download", "Add to favorites", "Add to collection…", "Select", "Delete…",
    ]);
    expect(visible(video({ download: { webCopy: true } })).slice(2, 4)).toMatchObject([
      { id: "download", label: "Download original", group: "open" }, { id: "download-web", label: "Download web copy", group: "open" },
    ]);
    expect(mediaTileActions(image()).map((action) => action.id)).not.toContain("download");
    // A selection offers Download before Clear selection only when the host saves the set.
    expect(mediaSelectionActions({ surface: "video", count: 2, canEdit: false, download: true }).filter((action) => !action.hidden).map((action) => action.label))
      .toEqual(["Add to favorites", "Remove from favorites", "Add to collection", "Download", "Clear selection"]);
    expect(mediaSelectionActions({ surface: "images", count: 2, canEdit: true }).filter((action) => !action.hidden).map((action) => action.id)).not.toContain("download");
  });

  it("the images selection offers Edit selected only when the role can edit", () => {
    const shown = (canEdit: boolean) => mediaSelectionActions({ surface: "images", count: 4, canEdit })
      .filter((action) => !action.hidden).map((action) => action.label);
    expect(shown(true)).toEqual(["Add to favorites", "Remove from favorites", "Add to collection", "Edit selected", "Clear selection"]);
    expect(shown(false)).toEqual(["Add to favorites", "Remove from favorites", "Add to collection", "Clear selection"]);
    // Video offers its own Edit selected.
    expect(mediaSelectionActions({ surface: "video", count: 4, canEdit: true }).filter((action) => !action.hidden).map((action) => action.label))
      .toEqual(["Add to favorites", "Remove from favorites", "Add to collection", "Edit selected", "Clear selection"]);
  });

  it("builds Menu items that call back with the action id and keep hidden flags", () => {
    const chosen: string[] = [];
    const items = mediaMenuItems(mediaTileActions(image({ canDelete: false })), (id) => chosen.push(id));
    expect(items.map((entry) => [entry.key, entry.hidden ?? false])).toEqual([
      ["open", false], ["copy-link", false], ["favorite", false], ["collect", false], ["select", false], ["delete", true],
    ]);
    items[3].onSelect();
    expect(chosen).toEqual(["collect"]);
    expect(items[5]).toMatchObject({ danger: true, icon: "trash", group: "danger" });
  });
});
