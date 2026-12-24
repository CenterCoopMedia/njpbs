import { doc, updateDoc } from "firebase/firestore";
import { db } from "./firebase";

/**
 * What one account's uploads start with, kept on the account so it follows the person to another
 * computer. The upload form shows these values in one line, and staff can change them for one
 * upload without changing the defaults. Every value may be empty: nothing here blocks an upload.
 *
 * The profile also holds data other code writes, so a stored value is checked when it is read, and
 * the form opens the collection to learn its name and whether the account can still add to it.
 */
export interface UploadDefaults {
  credit: string;
  license: string;
  collectionId: string | null;
  optimizeToWebp: boolean;
}

export const NO_UPLOAD_DEFAULTS: UploadDefaults = {
  credit: "",
  license: "",
  collectionId: null,
  optimizeToWebp: true,
};

/** The upload API's limits for an image, PDF or audio file. Videos take longer text. */
export const MAX_UPLOAD_CREDIT_LENGTH = 300;
export const MAX_UPLOAD_LICENSE_LENGTH = 120;

function text(value: unknown, limit: number): string {
  return typeof value === "string" && value.length <= limit ? value.trim() : "";
}

export function readUploadDefaults(preferences: unknown): UploadDefaults {
  const stored = (preferences as { upload?: unknown } | null | undefined)?.upload;
  if (!stored || typeof stored !== "object") return NO_UPLOAD_DEFAULTS;
  const { credit, license, collectionId, optimizeToWebp } = stored as Partial<Record<keyof UploadDefaults, unknown>>;
  return {
    credit: text(credit, MAX_UPLOAD_CREDIT_LENGTH),
    license: text(license, MAX_UPLOAD_LICENSE_LENGTH),
    collectionId: typeof collectionId === "string" && /^[0-9a-f]{64}$/.test(collectionId) ? collectionId : null,
    optimizeToWebp: optimizeToWebp !== false,
  };
}

export async function saveUploadDefaults(userId: string, value: UploadDefaults): Promise<void> {
  try {
    await updateDoc(doc(db, "users", userId), { "preferences.upload": value });
  } catch {
    throw new Error("Your upload defaults could not be saved. Try again.");
  }
}
