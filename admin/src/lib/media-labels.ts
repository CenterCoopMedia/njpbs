// One table of user-facing nouns and verbs for the media viewers (#1490, audit class 4). Video and
// photo use the same word for the same thing, and no label repeats the one around it (the old
// Details sheet > Details tab > Details section). Used by the redesign; Current keeps its words.
export const mediaLabels = {
  /** The item's name field, for every media type. */
  title: "Title",
  /** The inspector section that holds title, description and similar basics. */
  basicsSection: "Title and description",
  /** The tab that holds the editable fields. */
  detailsTab: "Details",
  /** The sheet (narrow widths) that holds the Details, Comments and Your review tabs. */
  detailsSheet: "Details and comments",
  /** The photo viewer's details panel, or its sheet at narrow widths. */
  photoDetails: "Image details",
  saveGroup: "Save changes",
  saveButton: "Save details",
  deleteAction: "Delete from library",
  recycleBin: "Recycle bin",
  clip: "Clip",
  clipPanel: "Create a clip",
  clipGroup: "Clip or transcribe",
  productionGroup: "Clip, broadcast copy and exports",
  download: "Download",
} as const;

export type MediaLabel = keyof typeof mediaLabels;
