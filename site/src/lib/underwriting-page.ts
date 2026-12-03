/**
 * Pages that play video or serve children carry no underwriting (PBS video
 * terms and child-directed standards). The layout decides that from the
 * rendered page, the same signal that turns analytics off, so a video embed,
 * a player inside a row or a child-directed home page all count.
 *
 * Staff text reaches attributes unescaped, so the layout cannot find a slot by
 * its markup. It sets a fresh nonce for each render before its slot renders;
 * each slot sits between comments that carry it, and nothing staff write can
 * guess it. A slot rendered without a nonce renders nothing.
 */
/**
 * Custom HTML runs staff scripts in a sandboxed srcdoc frame, so no scan of its
 * markup can rule out a player it builds at run time. Any page with one carries
 * no underwriting; a real srcdoc attribute always contains this text.
 */
export function hasCustomHtmlFrame(html: string): boolean {
  return /srcdoc\s*=/i.test(html);
}

export function underwritingMarkers(nonce: string): { start: string; end: string } {
  return { start: `<!--underwriting:${nonce}-->`, end: `<!--/underwriting:${nonce}-->` };
}

export function withoutUnderwriting(html: string, nonce: string): string {
  const { start, end } = underwritingMarkers(nonce);
  let output = "";
  let index = 0;
  for (let open = html.indexOf(start); open !== -1; open = html.indexOf(start, index)) {
    output += html.slice(index, open);
    const close = html.indexOf(end, open + start.length);
    // An unclosed slot drops the rest of the page's underwriting run, never leaks it.
    index = close === -1 ? html.length : close + end.length;
  }
  return output + html.slice(index);
}
