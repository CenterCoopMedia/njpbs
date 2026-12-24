/** True for a HEIC or HEIF photo, by its type or, when the system gives none, by its name. */
export function isHeicPhoto(file: File): boolean {
  return /^image\/hei[cf]$/i.test(file.type) || /\.hei[cf]$/i.test(file.name.trim());
}

/**
 * A JPEG copy of a HEIC photo, made by the browser's own decoder. Safari has one; other browsers
 * refuse the file, and the caller then gets the HEIC file back. The drawing is upright and holds only
 * pixels, so the copy has no location or other saved details.
 */
export async function jpegCopy(file: File): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context || !canvas.width || !canvas.height) return file;
    context.drawImage(image, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    // A browser gives the canvas memory back late. 30 large photos in one batch need it at once.
    canvas.width = canvas.height = 0;
    if (blob?.type !== "image/jpeg") return file;
    const name = `${file.name.trim().replace(/\.hei[cf]$/i, "")}.jpg`;
    return new File([blob], name, { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}
