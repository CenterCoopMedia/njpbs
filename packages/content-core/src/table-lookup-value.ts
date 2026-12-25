const WORDS = [
  [1e12, " trillion"],
  [1e9, " billion"],
  [1e6, " million"],
] as const;

/**
 * A dollar amount as the card shows it: whole dollars from $1,000 up, and "$12.4 million" from a million. The full list
 * keeps the exact amount. It reads the written amount, so the page and the browser use the same rule.
 */
export function shortTableValue(text: string): string {
  const match = /^(-?\$-?)([\d,]+(?:\.\d+)?)$/.exec(text);
  const amount = match ? Number(match[2].replaceAll(",", "")) : 0;
  if (!match || amount < 1000) return text;
  const whole = Math.round(amount);
  // 999,960,000 rounds to 1 billion, not to 1,000 million.
  const [size, word] = WORDS.find(([limit]) => Math.round(whole / (limit / 1000)) >= 1000) ?? [1, ""];
  return `${match[1]}${(whole / size).toLocaleString("en-US", { maximumFractionDigits: 1 })}${word}`;
}
