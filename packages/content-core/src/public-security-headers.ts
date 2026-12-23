import { BOARDWALK_EDIT_SCRIPT_HASH } from "./boardwalk-edit-script";
import { CSP_VIOLATION_SCRIPT_HASH } from "./csp-violation-script";
import { POSTS_INDEX_SCRIPT_HASH } from "./posts-index-script";
import { SCHEDULE_SCRIPT_HASH } from "./schedule-script";
import { SHARE_UPLOAD_ORIGIN } from "./share-upload-origin";

export const SECURITY_HEADER_BASELINE = {
  "content-security-policy-report-only": `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' '${BOARDWALK_EDIT_SCRIPT_HASH}' '${CSP_VIOLATION_SCRIPT_HASH}' '${POSTS_INDEX_SCRIPT_HASH}' '${SCHEDULE_SCRIPT_HASH}' https://jaws-prod.cdn.pbs.org https://public.flourish.studio https://challenges.cloudflare.com www.googletagmanager.com chimpstatic.com cdn.wisepops.com app.getwisp.co wisepops.net cdn.wisepops.net; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://public.flourish.studio https://image.pbs.org https://media.njpbs.org *.google-analytics.com www.googletagmanager.com cdn.wisepops.com tracking.wisepops.com dx4nr741tfc02.cloudfront.net wisp-production-storage.s3.amazonaws.com cdn.wisepops.net assets.wisepops.net; media-src 'self' https://media.njpbs.org; font-src 'self' https://media.njpbs.org; frame-src https://flo.uri.sh https://datawrapper.dwcdn.net https://interactives.apelections.org https://docs.google.com/forms/ https://e.infogram.com https://www.podbean.com https://w.soundcloud.com https://embed.documentcloud.org https://player.pbs.org https://www.youtube-nocookie.com https://www.youtube.com https://player.vimeo.com https://www.tiktok.com https://www.instagram.com https://www.facebook.com https://challenges.cloudflare.com notifications.wisepops.com wisepops.net; worker-src 'self'; connect-src 'self' https://huggingface.co https://us.aws.cdn.hf.co https://challenges.cloudflare.com https://report.njpbs.org https://intake.njpbs.org ${SHARE_UPLOAD_ORIGIN} *.google-analytics.com *.analytics.google.com www.googletagmanager.com activity.wisepops.com tracking.wisepops.com app.getwisp.co wisepops.net; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'`,
  "permissions-policy":
    'geolocation=(self "https://player.pbs.org"), encrypted-media=(self "https://player.pbs.org" "https://www.youtube-nocookie.com" "https://www.youtube.com" "https://player.vimeo.com" "https://www.facebook.com"), camera=(), microphone=(), payment=(), usb=()',
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "SAMEORIGIN",
} as const;
