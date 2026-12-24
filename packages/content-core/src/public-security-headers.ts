import { BOARDWALK_EDIT_SCRIPT_HASH } from "./boardwalk-edit-script";
import {
  ANALYTICS_DEFAULT_SCRIPT_HASH,
  HEADER_MENU_SCRIPT_HASH,
  MAILCHIMP_CONSENT_SCRIPT_HASH,
  PAGE_START_SCRIPT_HASH,
  READER_START_SCRIPT_HASH,
  WISEPOPS_CONSENT_SCRIPT_HASH,
} from "./inline-script-hashes";
import { POSTS_INDEX_SCRIPT_HASH } from "./posts-index-script";
import { SCHEDULE_SCRIPT_HASH } from "./schedule-script";
import { HIDE_SECTION_SCRIPT_HASH } from "./section-hide";
import { SHARE_UPLOAD_ORIGIN } from "./share-upload-origin";

export const SECURITY_HEADER_BASELINE = {
  "content-security-policy-report-only": `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' '${BOARDWALK_EDIT_SCRIPT_HASH}' '${POSTS_INDEX_SCRIPT_HASH}' '${SCHEDULE_SCRIPT_HASH}' '${HIDE_SECTION_SCRIPT_HASH}' '${PAGE_START_SCRIPT_HASH}' '${READER_START_SCRIPT_HASH}' '${HEADER_MENU_SCRIPT_HASH}' '${ANALYTICS_DEFAULT_SCRIPT_HASH}' '${MAILCHIMP_CONSENT_SCRIPT_HASH}' '${WISEPOPS_CONSENT_SCRIPT_HASH}' jaws-prod.cdn.pbs.org public.flourish.studio challenges.cloudflare.com static.cloudflareinsights.com *.app-us1.com www.googletagmanager.com chimpstatic.com cdn.wisepops.com app.getwisp.co wisepops.net cdn.wisepops.net; style-src 'self' 'unsafe-inline'; img-src 'self' data: public.flourish.studio image.pbs.org media.njpbs.org *.google-analytics.com www.googletagmanager.com cdn.wisepops.com tracking.wisepops.com dx4nr741tfc02.cloudfront.net wisp-production-storage.s3.amazonaws.com cdn.wisepops.net assets.wisepops.net; media-src 'self' media.njpbs.org; font-src 'self' media.njpbs.org; frame-src 'self' flo.uri.sh datawrapper.dwcdn.net interactives.apelections.org docs.google.com/forms/ e.infogram.com www.podbean.com w.soundcloud.com embed.documentcloud.org player.pbs.org www.youtube-nocookie.com www.youtube.com player.vimeo.com www.tiktok.com www.instagram.com www.facebook.com challenges.cloudflare.com notifications.wisepops.com wisepops.net; connect-src 'self' huggingface.co us.aws.cdn.hf.co challenges.cloudflare.com report.njpbs.org intake.njpbs.org ${SHARE_UPLOAD_ORIGIN} *.google-analytics.com *.analytics.google.com www.google.com www.googletagmanager.com activity.wisepops.com tracking.wisepops.com app.getwisp.co wisepops.net; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'`,
  "permissions-policy":
    'geolocation=(self "https://player.pbs.org"), encrypted-media=(self "https://player.pbs.org" "https://www.youtube-nocookie.com" "https://www.youtube.com" "https://player.vimeo.com" "https://www.facebook.com"), camera=(), microphone=(), payment=(), usb=()',
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "SAMEORIGIN",
} as const;
