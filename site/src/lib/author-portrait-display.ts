import {
  cardImage,
  type CmsImageThumbnail,
  type ImageFrame,
} from "../../../packages/content-core/src/cms-image-variants.ts";

/** The attributes of a staff photo. A retained bundle can have the one display address without the small files. */
export const portraitImage = (
  photo: { url: string; displayUrl: string; width: number; height: number; thumbnails?: readonly CmsImageThumbnail[] },
  frames: readonly ImageFrame[],
) => cardImage(photo.thumbnails ? photo : { ...photo, url: photo.displayUrl }, frames);

type PortraitPhoto = { url: string; displayUrl?: string };

type AuthorWithPortrait<T extends { photo?: PortraitPhoto | null }> = T extends { photo: infer Photo }
  ? Photo extends PortraitPhoto
    ? Omit<T, "photo"> & { photo: Photo & { displayUrl: string } }
    : T
  : T;

/** Retained public bundles stored only the original photo address. */
export function withAuthorPortraitDisplay<
  T extends {
    photo?: PortraitPhoto | null;
  },
>(author: T): AuthorWithPortrait<T> {
  const photo = author.photo;
  if (!photo || photo.displayUrl) return author as AuthorWithPortrait<T>;
  return {
    ...author,
    photo: { ...photo, displayUrl: photo.url },
  } as AuthorWithPortrait<T>;
}
