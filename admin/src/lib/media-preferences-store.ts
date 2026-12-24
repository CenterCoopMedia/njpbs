import { doc, updateDoc } from "firebase/firestore";
import { db } from "./firebase";
import type { UploadDefaults } from "./upload-defaults";

/** Writes one field of the signed-in person's own `preferences`. The rules refuse any other profile. */
export async function saveUploadDefaults(userId: string, value: UploadDefaults): Promise<void> {
  try {
    await updateDoc(doc(db, "users", userId), { "preferences.upload": value });
  } catch {
    throw new Error("Your upload defaults could not be saved. Try again.");
  }
}
