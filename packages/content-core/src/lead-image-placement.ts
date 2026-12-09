/** How every cropping frame shows a Post's lead image. A missing placement keeps
 * the centered crop the site has always drawn. Focal values are CSS
 * object-position fractions (0..1), as FocalPointControl stores them. */
export type LeadImagePlacement =
  { mode: "focal"; x: number; y: number } | { mode: "fit"; background: LeadImageFitBackground };

/** Letterbox colors for a fitted image, named by NJ PBS palette tokens. */
export const LEAD_IMAGE_FIT_BACKGROUNDS = {
  paper: { label: "White", token: "--color-paper" },
  page: { label: "Site background", token: "--bg-0" },
  navy: { label: "Deep navy", token: "--bg-2" },
  blue: { label: "PBS blue", token: "--pbs-blue" },
} as const;
export type LeadImageFitBackground = keyof typeof LEAD_IMAGE_FIT_BACKGROUNDS;
export const LEAD_IMAGE_FIT_BACKGROUND_IDS = Object.keys(LEAD_IMAGE_FIT_BACKGROUNDS) as LeadImageFitBackground[];

const fraction = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

export function isLeadImagePlacement(value: unknown): value is LeadImagePlacement {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (record.mode === "focal") {
    return keys.length === 3 && fraction(record.x) && fraction(record.y);
  }
  return (
    record.mode === "fit" &&
    keys.length === 2 &&
    typeof record.background === "string" &&
    Object.hasOwn(LEAD_IMAGE_FIT_BACKGROUNDS, record.background)
  );
}

/** Inline declarations for an object-fit cover image in a cropping frame. */
export function leadImagePlacementStyle(placement: LeadImagePlacement | undefined): string {
  if (!placement) return "object-position: center;";
  if (placement.mode === "focal") {
    return `object-position: ${Math.round(placement.x * 1000) / 10}% ${Math.round(placement.y * 1000) / 10}%;`;
  }
  return `object-fit: contain; object-position: center; background-color: var(${LEAD_IMAGE_FIT_BACKGROUNDS[placement.background].token});`;
}

/** Placement for frames that only draw a placed image; undefined keeps their CSS. */
export function placedLeadImageStyle(placement: unknown): string | undefined {
  return isLeadImagePlacement(placement) ? leadImagePlacementStyle(placement) : undefined;
}
