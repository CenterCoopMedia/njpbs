import { doc, updateDoc } from "firebase/firestore";
import { db } from "./firebase";

export type StaffEmailLevel = "needs_me" | "everything" | "urgent" | "none";

type Profile =
  | {
      preferences?: { staffEmail?: { level?: unknown } | null; mediaAlerts?: { email?: unknown } | null } | null;
    }
  | null
  | undefined;

/** The same rule as staffEmailLevel in functions/lib/staff-email-choice.js. */
export function readStaffEmailLevel(profile: unknown): StaffEmailLevel {
  const preferences = (profile as Profile)?.preferences;
  const level = preferences?.staffEmail?.level;
  if (level === "needs_me" || level === "everything" || level === "urgent" || level === "none") return level;
  return preferences?.mediaAlerts?.email === true ? "everything" : "needs_me";
}

export async function saveStaffEmailLevel(userId: string, level: StaffEmailLevel): Promise<void> {
  await updateDoc(doc(db, "users", userId), { "preferences.staffEmail.level": level });
}
