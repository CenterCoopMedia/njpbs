/**
 * The JPEG address of a public image, for feed readers and RSS-to-email tools that cannot show WebP (#1184).
 *
 * The address holds the category, asset and content hash of the stored file, so a replaced image gets a new one. The
 * public Worker makes the JPEG on request at one fixed width. Images of the NJ Spotlight archive are left out.
 */
const MEDIA = "https://media.njpbs.org/cms-media/";
const PATH = "/feeds/images/";
const FILE = /^(?!spotlight\/)[a-z0-9]+(?:-[a-z0-9]+)*\/[A-Za-z0-9_-]{1,128}\/[a-f0-9]{64}\.(?:jpg|png|webp)$/;

export const FEED_IMAGE_WIDTH = 1200;

/** Null when the feed must name the stored file itself: another kind of file, or a JPEG that is small enough. */
export function feedImage(
  image: { url: string; width: number; height: number },
  site: string,
): { url: string; mimeType: "image/jpeg"; width: number; height: number } | null {
  const file = image.url.slice(MEDIA.length);
  if (!image.url.startsWith(MEDIA) || !FILE.test(file) || (file.endsWith(".jpg") && image.width <= FEED_IMAGE_WIDTH))
    return null;
  const width = Math.min(image.width, FEED_IMAGE_WIDTH);
  return {
    url: new URL(`${PATH}${file}.jpg`, site).toString(),
    mimeType: "image/jpeg",
    width,
    height: Math.max(1, Math.round((image.height * width) / image.width)),
  };
}

export const isFeedImagePath = (pathname: string): boolean => pathname.startsWith(PATH);

/** The stored file of a JPEG address, or null for any other address. */
export function feedImageSource(pathname: string): string | null {
  const file = pathname.slice(PATH.length, -".jpg".length);
  return isFeedImagePath(pathname) && pathname.endsWith(".jpg") && FILE.test(file) ? MEDIA + file : null;
}
