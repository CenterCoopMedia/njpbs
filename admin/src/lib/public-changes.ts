import { doc, onSnapshot } from "firebase/firestore";
import { db } from "./firebase";

/**
 * Calls back with the time of the newest public change, now and after each publication or removal.
 * The server moves this record in the same transaction as the change, so Boardwalk does not have to
 * ask the public site at intervals. Without the record, a screen still reads the status when it opens
 * and when the window gets the focus.
 */
export function watchPublicChanges(onChange: (changedAt: number) => void): () => void {
  // The shell holds this listener, so one that cannot start must not take the shell down.
  try {
    return onSnapshot(
      doc(db, "system/publicDeployment/contexts/public"),
      (snapshot) => {
        const changedAt: unknown = snapshot.data()?.changedAt?.toMillis?.();
        if (typeof changedAt === "number") onChange(changedAt);
      },
      () => {},
    );
  } catch {
    return () => {};
  }
}
