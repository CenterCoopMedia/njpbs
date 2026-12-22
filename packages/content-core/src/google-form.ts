/** Google does not report a form's height to the page, so staff can set one.
 * content-model.ts accepts `mobileHeight` in this same range. */
export const GOOGLE_FORM_HEIGHT_LIMITS = Object.freeze({ min: 320, max: 4096 });
// Measured on public forms: four short questions need about 1,170 pixels on a
// wide page. A narrow column wraps the text and needs up to a quarter more.
export const GOOGLE_FORM_DEFAULT_HEIGHT = 1200;
const NARROW_HEIGHT_RATIO = 1.25;

const FORM_PATH = /^\/forms\/d\/e\/([A-Za-z0-9_-]{20,128})\/viewform\/?$/;
const FRAME_SRC = /^https:\/\/docs\.google\.com\/forms\/d\/e\/[A-Za-z0-9_-]{20,128}\/viewform\?embedded=true$/;

interface GoogleForm {
  /** The framed form. */
  src: string;
  /** The same form as a page of its own. */
  href: string;
  /** The height in Google's pasted embed code, which Google measures from the form. */
  pastedHeight?: number;
}

function iframeAttribute(value: string, name: "src" | "height"): string | undefined {
  return new RegExp(`<iframe\\b[^>]*\\s${name}\\s*=\\s*["']([^"']+)["']`, "i").exec(value)?.[1];
}

function pastedUrl(value: string): URL | null {
  const link = (iframeAttribute(value, "src") ?? value).trim().replaceAll("&amp;", "&");
  try {
    return new URL(/^(?:docs\.google\.com|forms\.gle)\//i.test(link) ? `https://${link}` : link);
  } catch {
    return null;
  }
}

/**
 * The form in a Google Forms link or pasted embed code, or null for anything else.
 * Both addresses are rebuilt from the checked form ID, never copied.
 */
export function googleForm(value: string): GoogleForm | null {
  const url = pastedUrl(value);
  if (url?.protocol !== "https:" || url.hostname !== "docs.google.com" || url.username || url.password || url.port)
    return null;
  const id = FORM_PATH.exec(url.pathname)?.[1];
  if (!id) return null;
  const href = `https://docs.google.com/forms/d/e/${id}/viewform`;
  const height = Number(iframeAttribute(value, "height"));
  return {
    src: `${href}?embedded=true`,
    href,
    ...(Number.isInteger(height) && height > 0
      ? {
          pastedHeight: Math.min(GOOGLE_FORM_HEIGHT_LIMITS.max, Math.max(GOOGLE_FORM_HEIGHT_LIMITS.min, height)),
        }
      : {}),
  };
}

export function isGoogleFormFrameSrc(src: string): boolean {
  return FRAME_SRC.test(src);
}

/** What to paste instead, for a Google address that the Embed block cannot show as a form. */
export function googleFormLinkError(value: string): string | null {
  const url = pastedUrl(value);
  if (!url || !["docs.google.com", "forms.gle"].includes(url.hostname) || googleForm(value)) return null;
  if (url.hostname === "forms.gle")
    return "This is a short link, and a page cannot show it. Open it in your browser, then copy the full address of the form. It starts with https://docs.google.com/forms/d/e/ and has /viewform in it.";
  return "This Google address is not a published form. In Google Forms, publish the form, open the link you send to people, and paste that address. It starts with https://docs.google.com/forms/d/e/ and has /viewform in it. For another Google file, use a link in the text.";
}

/** The room held for the form at each width before it loads. */
export function googleFormHeights(
  form: GoogleForm,
  data: { height?: number; mobileHeight?: number },
): { height: number; narrowHeight: number } {
  const allowed = (value: number | undefined) =>
    Number.isInteger(value) && value! >= GOOGLE_FORM_HEIGHT_LIMITS.min && value! <= GOOGLE_FORM_HEIGHT_LIMITS.max
      ? value
      : undefined;
  const height = allowed(data.height) ?? form.pastedHeight ?? GOOGLE_FORM_DEFAULT_HEIGHT;
  return { height, narrowHeight: allowed(data.mobileHeight) ?? Math.round(height * NARROW_HEIGHT_RATIO) };
}
