import { Timestamp } from "firebase/firestore";
import { expect, it, vi } from "vitest";

const listener = vi.hoisted(() => ({ next: undefined as ((snapshot: unknown) => void) | undefined }));
vi.mock("../src/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", async (original) => ({
  ...(await original<typeof import("firebase/firestore")>()),
  doc: () => ({}),
  onSnapshot: (_ref: unknown, next: (snapshot: unknown) => void) => {
    listener.next = next;
    return () => {};
  },
}));

import { watchPublicChanges } from "../src/lib/public-changes";

it("names a change in the whole milliseconds that the public site accepts", () => {
  const onChange = vi.fn();
  watchPublicChanges(onChange);
  listener.next!({ data: () => ({ changedAt: new Timestamp(1_798_210_800, 123_456_000) }) });
  expect(onChange).toHaveBeenCalledExactlyOnceWith(1_798_210_800_124);
  expect(onChange.mock.calls[0][0].toString(36)).toMatch(/^[0-9a-z]{1,9}$/);
  listener.next!({ data: () => undefined });
  expect(onChange).toHaveBeenCalledTimes(1);
});
