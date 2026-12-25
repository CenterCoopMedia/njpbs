/**
 * The operator's reviewed release assertion for public author-profile routes.
 *
 * Defaults off. Enable only after current-host route, privacy and withdrawal
 * acceptance. This build flag controls the Publish affordance and related copy;
 * it does not deploy routes or publish/withdraw any profile by itself.
 */
export const AUTHOR_PAGES_LIVE = import.meta.env.VITE_AUTHOR_PAGES_LIVE === "true";

export type AuthorPhotoAssetSource = "library" | "upload";
export type AuthorPhotoSaveMode = "immediate" | "profile-save";
export type AuthorPhotoSubject = "self" | "other";

export interface AuthorProfileReleaseCopy {
  adminOverview: string;
  adminPublishedBadge: string;
  adminPublishedDescription: (publicPath?: string | null) => string;
  adminPublishingDescription: string;
  adminStateColumn: string;
  photoDescription: (who: string) => string;
  /** What the author page does now, and who can turn it on or off, for its own author. */
  selfPage: (state: { canTurnOn: boolean; published: boolean }) => { effect: string; who: string };
}

/** Select every route-state sentence from the public author-route gate. */
export function buildAuthorProfileReleaseCopy(pagesLive: boolean): AuthorProfileReleaseCopy {
  if (pagesLive) {
    return {
      adminOverview:
        "Open a staff member's profile to correct it or take it off the public site. Profile changes are recorded in the activity log and do not change anyone's role or access.",
      adminPublishedBadge: "Published",
      adminPublishedDescription: (publicPath) =>
        `This profile is public${publicPath ? ` at ${publicPath}` : ""}. Withdrawing takes that page down. Their published work stays online, and they keep their CMS access.`,
      adminPublishingDescription:
        "Publishing puts the person's name, job title, bio, photo and links on a public page anyone can read, and links their published work to it. Withdrawing takes that page down. Their work stays published either way.",
      adminStateColumn: "Public profile",
      photoDescription: (who) => `Optional. A square crop of ${who} photo appears beside ${who} published work.`,
      selfPage: ({ canTurnOn, published }) =>
        published
          ? {
              effect:
                "Anyone can read it. When you save a change here, the page changes too. If you turn it off, your stories stay online and the address stays the same.",
              who: canTurnOn
                ? "You and the admins can turn it off or on."
                : "You can turn it off. Only an admin can turn it on again.",
            }
          : {
              effect:
                "Only staff can see this profile. When the page is on, anyone can read your name, job title, bio, photo and links, and your stories link to it.",
              who: canTurnOn ? "You and the admins can turn it on." : "Ask an admin to turn it on in Staff profiles.",
            },
    };
  }

  return {
    adminOverview:
      "Open a staff member's profile to correct it or withdraw its published profile data. Self-service profile publication is paused. Profile changes are recorded in the activity log and do not change anyone's role or access.",
    adminPublishedBadge: "Published in CMS",
    adminPublishedDescription: (publicPath) =>
      `This profile is marked published in the CMS${publicPath ? ` at ${publicPath}` : ""}. Self-service profile publication is paused. Withdrawing removes its public profile data; confirm removal on the public site. Their published work stays online, and they keep their CMS access.`,
    adminPublishingDescription:
      "Self-service profile publication is paused. Administrators can still publish profiles. Publishing puts the person's name, job title, bio, photo and links on a public page anyone can read. Published profiles can still be updated or unpublished.",
    adminStateColumn: "Profile state",
    photoDescription: (who) =>
      `Optional. Use a square crop of ${who} photo for the public profile. Self-service profile publication is paused.`,
    selfPage: ({ published }) =>
      published
        ? {
            effect:
              "When you save a change here, its public data changes too. Look at the page to check the change. If you turn it off, your stories stay online.",
            who: "You can turn it off. It is not possible to turn pages on here at the moment; only an admin can turn it on again.",
          }
        : {
            effect: "Only staff can see this profile. You can prepare it and save it.",
            who: "It is not possible to turn pages on here at the moment. An admin can do it in Staff profiles.",
          },
  };
}

export const AUTHOR_PROFILE_RELEASE_COPY = buildAuthorProfileReleaseCopy(AUTHOR_PAGES_LIVE);

interface AuthorPhotoActionCopyOptions {
  assetSource: AuthorPhotoAssetSource;
  profileIsPublished: boolean;
  saveMode: AuthorPhotoSaveMode;
  subject: AuthorPhotoSubject;
}

/** Explain the file, save, and release effects of one photo choice. */
export function authorPhotoActionCopy({
  assetSource,
  profileIsPublished,
  saveMode,
  subject,
}: AuthorPhotoActionCopyOptions): string {
  const profile = subject === "self" ? "your profile" : "this profile";
  const action =
    assetSource === "library"
      ? saveMode === "immediate"
        ? `This uses the existing media asset and saves it to ${profile}. It does not upload another copy.`
        : `This uses the existing media asset. It does not upload another copy. Save ${profile} to attach it.`
      : saveMode === "immediate"
        ? `This action uploads the photo and saves it to ${profile}.`
        : `Uploading adds the photo to the media library. Save ${profile} to attach it.`;

  if (AUTHOR_PAGES_LIVE) {
    return profileIsPublished
      ? `${action} Saving the photo updates the public profile.`
      : `${action} The photo can appear after the profile is published.`;
  }

  return profileIsPublished
    ? `${action} This profile is marked published in the CMS. Saved photo changes update its public profile data. Check the public page to confirm changes.`
    : subject === "other"
      ? `${action} This profile is private. An administrator can publish it, making this photo public.`
      : `${action} This profile is private. The photo can appear publicly after the profile is published; self-service profile publication is paused.`;
}
