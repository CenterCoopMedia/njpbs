import { createContext } from "react";

/** The comment id from the page address, so the item it opens shows that comment first. */
export const LinkedCommentContext = createContext<string | null>(null);
