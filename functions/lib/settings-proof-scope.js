"use strict";

const {
  STORY_CTAS_SETTINGS_ID,
  COVERAGE_LABELS_SETTINGS_ID,
  PUBLIC_UNDERWRITING_SETTINGS_ID,
  PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID,
} = require("./cms-settings-contract");

/** @type {(metadata: any) => boolean} */
const everyPost = () => true;
const EVERYTHING = Object.freeze({ homeOnly: false, showsPost: everyPost });
// Of the CMS Pages, only Home shows these settings. Post lists and author pages have their own consumers.
// site/tests/settings-proof-scope.test.ts fails when another Page component starts to read one of them.
const HOME_AND_POSTS = Object.freeze({
  [STORY_CTAS_SETTINGS_ID]: (metadata) => metadata.disableStoryCtas !== true,
  // An older live blog names its label in its branding (published-post-reader.js).
  [COVERAGE_LABELS_SETTINGS_ID]: (metadata) => Boolean(metadata.coverageLabelId || metadata.liveBlog?.branding),
  [PUBLIC_UNDERWRITING_SETTINGS_ID]: (metadata) => !metadata.liveBlog,
});

/** The Pages and Posts that one publication can change. `showsPost` is null when it changes no Post.
 * Every other setting, and every record or card publication, keeps the full set of Pages. */
function settingsProofScope(queue) {
  const identity = queue.settingsPublication;
  if (!identity) return EVERYTHING;
  if (Object.hasOwn(HOME_AND_POSTS, identity.id)) return { homeOnly: true, showsPost: HOME_AND_POSTS[identity.id] };
  if (identity.id === PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID && identity.bannerOnEveryPage === false)
    return { homeOnly: true, showsPost: null };
  return EVERYTHING;
}

/** The NJ Decides mode puts the banner on every Page and Post. A publication that turns the mode off must
 * prove all of them too, and so must the next one when that proof did not finish. */
function bannerOnEveryPage({ published, previous, previousQueue }) {
  const unfinished =
    previousQueue?.settingsPublication &&
    previousQueue.settingsPublication.bannerOnEveryPage !== false &&
    !previousQueue.consumerReceipts?.pages;
  return Boolean(published.values.njDecides || previous?.values?.njDecides || unfinished);
}

module.exports = { everyPost, settingsProofScope, bannerOnEveryPage };
