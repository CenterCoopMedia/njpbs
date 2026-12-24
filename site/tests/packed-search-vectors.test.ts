import { describe, expect, it } from "vitest";
import { DIMENSIONS, QUERY_PREFIX, type MeaningResponse } from "../../packages/browser-search/contracts";
import { normalize, packVector } from "../../packages/browser-search/math";
import { createMeaningRuntime } from "../../packages/browser-search/runtime";
import saved from "../../tests/fixtures/search-vectors.json";

const numbers = (base64: string) => {
  const bytes = Uint8Array.from(Buffer.from(base64, "base64"));
  return Float32Array.from(new Int16Array(bytes.buffer), (value) => value / 32767);
};
const questions = new Map(saved.searches.map(({ query, vector }) => [QUERY_PREFIX + query, numbers(vector)]));

/** Sends the passages and each search to the code that runs in the reader's browser. */
async function results(form: (vector: Float32Array) => number[] | string) {
  const waiting = new Map<number, (message: MeaningResponse) => void>();
  const receive = createMeaningRuntime(
    async () => async (text) => questions.get(text)!,
    (message) => {
      if (message.type !== "progress") waiting.get(message.id)!(message);
    },
  );
  const documents = saved.passages.map(({ id, url, vector }) => ({ id, text: url, vector: form(numbers(vector)) }));
  const answer = (id: number, send: () => void) =>
    new Promise<MeaningResponse>((resolve) => {
      waiting.set(id, resolve);
      send();
    });
  const prepared = await answer(1, () => receive({ id: 1, type: "prepare", documents }));
  expect(prepared).toMatchObject({ type: "result", value: { count: saved.passages.length, encoded: 0 } });
  const found: Record<string, { id: string; score: number }[]> = {};
  for (const [index, { query }] of saved.searches.entries()) {
    const id = index + 2;
    const options = { limit: 30, minScore: 0.55 };
    const message = await answer(id, () => receive({ id, type: "search", query, options }));
    found[query] = (message as { value: { id: string; score: number }[] }).value;
  }
  return found;
}

describe("packed search vectors", () => {
  it.each([
    ["lists of numbers", (vector: Float32Array) => [...vector]],
    ["packed text", packVector],
  ])("gives the saved first result of each search from %s", async (_name, form) => {
    const found = await results(form);
    expect(saved.searches.length).toBe(8);
    expect(Object.fromEntries(Object.entries(found).map(([query, [first]]) => [query, first?.id]))).toEqual(
      Object.fromEntries(saved.searches.map(({ query, first }) => [query, first])),
    );
  });

  it("keeps each score within 0.005 of the score from the numbers", async () => {
    const [exact, packed] = await Promise.all([results((vector) => [...vector]), results(packVector)]);
    for (const { query } of saved.searches) {
      const scores = new Map(packed[query].map(({ id, score }) => [id, score]));
      for (const { id, score } of exact[query]) {
        // A score at the 0.55 limit can fall to the other side of it.
        if (score > 0.555) expect(Math.abs(scores.get(id)! - score), `${query} ${id}`).toBeLessThan(0.005);
      }
    }
  });

  it("uses one byte for each number and keeps the sign", () => {
    const vector = Array(DIMENSIONS).fill(0);
    [vector[0], vector[1], vector[2]] = [-0.5, 0.25, 0.5];
    expect(packVector(vector)).toHaveLength(DIMENSIONS * (4 / 3));
    const [first, second, third] = normalize(packVector(vector));
    expect([first, second, third].map((value) => Number(value.toFixed(2)))).toEqual([-0.67, 0.34, 0.67]);
  });

  it.each(["", "not base64!", btoa("short")])("refuses the text %j", (text) => {
    expect(() => normalize(text)).toThrow("invalid_vector");
  });
  it.each([[[0, 0]], [[Number.NaN, 1]], [[Infinity, 1]]])("does not pack %j", (vector) => {
    expect(() => packVector(vector)).toThrow("invalid_vector");
  });
});
