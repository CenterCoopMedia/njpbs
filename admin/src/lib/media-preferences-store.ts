import { doc, updateDoc } from "firebase/firestore";
import { db } from "./firebase";
import type { UploadDefaults } from "./upload-defaults";

// Writes fields of the signed-in person's own `preferences`. The rules refuse any other profile.

export async function saveUploadDefaults(userId: string, value: UploadDefaults): Promise<void> {
  try {
    await updateDoc(doc(db, "users", userId), { "preferences.upload": value });
  } catch {
    throw new Error("Your upload defaults could not be saved. Try again.");
  }
}

/** Each field alone, so a choice from another computer in another field stays. */
export async function saveMediaDisplay(userId: string, fields: Readonly<Record<string, unknown>>): Promise<void> {
  const update = Object.entries(fields).map(([field, value]) => [`preferences.mediaDisplay.${field}`, value]);
  await updateDoc(doc(db, "users", userId), Object.fromEntries(update));
}
