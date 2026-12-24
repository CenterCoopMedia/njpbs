import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { richTextExtensions } from "../src/lib/rich-text";
import { cleanPastedHtml } from "../src/lib/pasted-html";

// Clipboard HTML in the shape each word processor writes (#5146). The expected documents are the
// paragraphs of the source document, not the cleaner's output.
const fixture = (name: string) => readFileSync(resolve(process.cwd(), "tests/fixtures/clipboard", name), "utf8");
const text = (value: string, ...marks: string[]): JSONContent =>
  marks.length ? { type: "text", text: value, marks: marks.map((type) => ({ type })) } : { type: "text", text: value };
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });

let editor: Editor | undefined;
const pasted = (paste: (editor: Editor) => void, shortTextOnly = false) => {
  editor = new Editor({ extensions: richTextExtensions({}, shortTextOnly) });
  paste(editor);
  return editor.getJSON().content as JSONContent[] | undefined;
};

beforeAll(() => {
  // jsdom has no ClipboardEvent; EditorView.pasteHTML only needs one to exist.
  (globalThis as { ClipboardEvent?: unknown }).ClipboardEvent ??= class extends Event {
    clipboardData = null;
  };
});
afterEach(() => editor?.destroy());

describe("pasting into a rich-text field", () => {
  it("keeps a Google Docs paste to its own paragraphs, heading, list, link and marks", () => {
    expect(pasted((e) => e.view.pasteHTML(fixture("google-docs.html")))).toEqual([
      { type: "heading", attrs: { level: 2 }, content: [text("Council votes on the budget")] },
      paragraph(text("TRENTON — The council met on Tuesday to vote on the "), text("2027 budget", "bold"), text(".")),
      paragraph(
        text("Read the plan", "italic"),
        text(" on the "),
        {
          type: "text",
          text: "Treasury site",
          marks: [{ type: "link", attrs: expect.objectContaining({ href: "https://www.nj.gov/treasury/" }) }],
        },
        text("."),
      ),
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [paragraph(text("Schools"))] },
          { type: "listItem", content: [paragraph(text("Roads"))] },
        ],
      },
      paragraph(text("The vote is final.")),
      paragraph(text("Next year's vote is in March."), { type: "hardBreak" }, text("— Staff report")),
    ]);
  });

  it("drops the blank paragraphs Word and Pages write between paragraphs", () => {
    expect(pasted((e) => e.view.pasteHTML(fixture("word.html")))).toEqual([
      paragraph(text("TRENTON — The council met on Tuesday.")),
      paragraph(text("The vote", "bold"), text(" is "), text("final", "italic"), text(".")),
    ]);
    editor?.destroy();
    // Pages writes its bold as a class rule; jsdom applies no style sheets, so the Playwright
    // paste check in editor-paste.spec.ts covers that mark.
    const pages = pasted((e) => e.view.pasteHTML(fixture("pages.html")));
    expect(pages?.map((node) => [node.type, node.content?.map((child) => child.text).join("")])).toEqual([
      ["paragraph", "TRENTON — The council met on Tuesday."],
      ["paragraph", "The vote is final."],
    ]);
  });

  it("turns Word list paragraphs into lists and drops links into the source document", () => {
    const item = (level: number, marker: string, words: string, list = 1) =>
      `<p class=MsoListParagraph style='margin-left:.5in;mso-list:l0 level${level} lfo${list}'><![if !supportLists]>` +
      `<span style='font-family:Symbol'><span style='mso-list:Ignore'>${marker}<span>&nbsp;&nbsp; </span></span></span>` +
      `<![endif]>${words}<o:p></o:p></p>`;
    pasted((e) =>
      e.view.pasteHTML(
        item(1, "·", "Schools") +
          item(2, "o", "Lunch", 3) +
          item(1, "·", "Roads") +
          "<p class=MsoNormal>Then<a href='#_ftn1'>[1]</a>:</p>" +
          item(1, "3.", "Vote") +
          item(1, "4.", "Sign") +
          item(2, "4.1.", "Date") +
          item(1, "1.", "Next list", 2) +
          item(1, "0.", "From zero", 4),
      ),
    );
    expect(editor?.getHTML()).toBe(
      "<ul><li><p>Schools</p><ul><li><p>Lunch</p></li></ul></li><li><p>Roads</p></li></ul>" +
        '<p>Then[1]:</p><ol start="3"><li><p>Vote</p></li><li><p>Sign</p><ol><li><p>Date</p></li></ol></li></ol><ol><li><p>Next list</p></li></ol>' +
        '<ol start="0"><li><p>From zero</p></li></ol>',
    );
  });

  it("keeps typed Word numbers in a field that has no lists", () => {
    const item = (marker: string, words: string) =>
      `<p style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>${marker}<span>&nbsp;</span></span>${words}</p>`;
    const saved = pasted((e) => e.view.pasteHTML(item("1.", "First") + item("2.", "Second")), true);
    expect(saved?.map((node) => node.content?.[0].text)).toEqual(["1.\u00a0First", "2.\u00a0Second"]);
  });

  it("keeps plain-text paste, a leading line break and the editor's own copied HTML as they were", () => {
    expect(pasted((e) => e.view.pasteText("First line\n\nSecond line"))).toEqual([
      paragraph(text("First line")),
      paragraph(text("Second line")),
    ]);
    editor?.destroy();
    // A selection copied from the start of a line keeps its Shift+Enter break.
    expect(pasted((e) => e.view.pasteHTML("<p><br>Second line</p>"))).toEqual([
      paragraph({ type: "hardBreak" }, text("Second line")),
    ]);
    const ownCopy = '<p data-pm-slice="1 1 []">One</p><p></p><p>Two</p>';
    expect(cleanPastedHtml(ownCopy)).toBe(ownCopy);
  });
});
