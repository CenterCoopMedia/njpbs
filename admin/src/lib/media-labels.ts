// One table of user-facing nouns and verbs for the media viewers (#1490). Video and photo use the
// same word for the same thing, and no label repeats the one around it (the old Details tab >
// Details section).
export const mediaLabels = {
  /** The item's name field, for every media type. */
  title: "Title",
  /** The image's suggested alt text field. Editors confirm alt text in context. */
  altText: "Alt text",
  /** The place a photo or video was shot: a name, never coordinates (#832). */
  shootLocation: "Where it was shot",
  /** The person or team that maintains an item, for every media type. Not the uploader. */
  steward: "Maintained by",
  /** The inspector section that holds the title, description and similar basics. */
  basicsSection: "Title and description",
  /** Heading of the group that holds Save details. */
  saveGroup: "Save changes",
  /** Heading of the group that deletes an item from the library. */
  deleteAction: "Delete from library",
  /** The button and menu item that open the delete dialog. */
  deleteMenuAction: "Delete…",
  /** Heading of the group under the player that starts a clip or a transcript. */
  clipGroup: "Clip, transcribe and details",
  /** Heading of the context column's production tools. */
  productionGroup: "Clip, copies and exports",
  /** Heading of the video transcription keys in Account settings. */
  transcriptionKeys: "Transcription keys",
  /** Title of the narrow-width sheet that holds the video details, comments and review. */
  detailsSheet: "Details and comments",
  /** Heading of the photo viewer's details, and the title of its narrow-width sheet. */
  photoDetails: "Image details",
} as const;
