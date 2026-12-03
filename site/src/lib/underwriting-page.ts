/**
 * Pages that play video or serve children carry no underwriting (PBS video
 * terms and child-directed standards). The layout decides that from the
 * rendered page, the same signal that turns analytics off, so a video embed,
 * a player inside a row or a child-directed home page all count.
 */
export function withoutUnderwriting(html: string): string {
  return html.replace(/<aside\b[^>]*\sdata-underwriting(?:[\s=>])[\s\S]*?<\/aside>/gi, "");
}
