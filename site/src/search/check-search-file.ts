import {
  MODEL_ID,
  MODEL_REVISION,
  type MeaningMatch,
  type MeaningResponse,
} from "../../../packages/browser-search/contracts";
import { createMeaningRuntime, usableDocuments } from "../../../packages/browser-search/runtime";
import { admittedPassage } from "../lib/meaning-search";

/**
 * Loads a search file with the code that runs in the reader's browser, and asks for its first
 * good passage by the numbers of that passage. No model is downloaded. `fault` says why search does not
 * answer. `leftOut` counts the bad rows, which do not turn search off.
 */
export async function checkSearchFile(file: unknown): Promise<{ fault?: string; leftOut?: number }> {
  const index = file as { version?: number; model?: string; revision?: string; passages?: unknown } | null;
  if (index?.version !== 1 || index.model !== MODEL_ID || index.revision !== MODEL_REVISION)
    return { fault: "The search file has another version or model" };
  if (!Array.isArray(index.passages)) return { fault: "The search file has no passage list" };
  if (!index.passages.length) return { fault: "The search file has no passages" };
  const documents = index.passages
    .filter((passage: unknown) => admittedPassage(passage, "public"))
    .map(({ id, title, text, vector }) => ({ id, text: `${title}\n${text}`, vector }));
  if (!documents.length) return { fault: "The search file has no public passages" };
  // The question is a row that search keeps.
  let question: Float32Array = new Float32Array();
  try {
    question = usableDocuments(documents).find(({ vector }) => vector)?.vector ?? question;
  } catch {
    // The runtime below names this fault.
  }
  const [loaded, found] = await new Promise<[MeaningResponse, MeaningResponse]>((resolve) => {
    const answers = new Map<number, MeaningResponse>();
    const receive = createMeaningRuntime(
      async () => async () => question,
      (message) => {
        if (message.type === "progress") return;
        answers.set(message.id, message);
        const loaded = answers.get(1);
        const found = answers.get(2);
        if (loaded && found) resolve([loaded, found]);
      },
    );
    receive({ id: 1, type: "prepare", documents });
    receive({ id: 2, type: "search", query: "question", options: { limit: 30, minScore: 0.55 } });
  });
  if (loaded.type === "error") return { fault: `The search file does not load: ${loaded.code}` };
  if (found.type === "error") return { fault: `Search gives an error: ${found.code}` };
  if (!(found as { value: MeaningMatch[] }).value.length) return { fault: "Search gives no answer" };
  return { leftOut: index.passages.length - (loaded as { value: { count: number } }).value.count };
}
