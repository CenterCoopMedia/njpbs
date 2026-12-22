/** Why a new file, viewing copy or restore did not go into use, and what to do next. File versions and alerts share it. */
export function videoVersionFailure(copyOnly: boolean, errorCode: string | null | undefined): string {
  if (errorCode === "replacement_permission_changed" || errorCode === "replacement_video_changed") {
    const cause =
      errorCode === "replacement_permission_changed"
        ? "publish or video-management permission changed"
        : "the video changed";
    return copyOnly
      ? `The new viewing copy stopped because ${cause}. The current viewing copy is unchanged. Reload its details; an authorized staff member can try again.`
      : `The replacement stopped because ${cause}. The current file is unchanged. Reload its details; an authorized staff member can replace or restore it again.`;
  }
  if (!copyOnly)
    return "The replacement could not be processed. The previous file is still live. Choose Replace file to try again.";
  return errorCode === "original_archived"
    ? "A new viewing copy needs the original file, which is archived. Restore the original, then try again. The current viewing copy stays in use."
    : "The new viewing copy could not be made. The current viewing copy stays in use. Choose Make a new viewing copy to try again.";
}
