import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { richTextExtensions } from "../src/lib/rich-text";
import { cleanPastedHtml } from "../src/lib/pasted-html";
import { markPastedTables, splitAtTables } from "../src/lib/pasted-tables";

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

  // word-lists.html and word-tables.html come from .docx files that the docx library wrote. The markers are
  // counted from the numbering part of each file and stand in the form that Word gives the clipboard.
  it("keeps the letters, Roman numbers and words that number Word lists", () => {
    pasted((e) => e.view.pasteHTML(fixture("word-lists.html")));
    const items = (...names: string[]) => names.map((name) => `<li><p>${name}</p></li>`).join("");
    expect(editor?.getHTML()).toBe(
      "<p>The council set these rules.</p>" +
        `<ol type="a"><li><p>Residents speak first</p><ol type="i">${items("Three minutes each", "One turn each")}</ol></li>` +
        `${items("Staff answer")}</ol><p>A break follows.</p><ol start="3" type="a">${items("The council votes")}</ol>` +
        '<p>Agenda</p><ol type="I"><li><p>Budget</p><ol type="A"><li><p>Schools</p></li><li><p>Roads</p>' +
        `<ol>${items("Route 21")}</ol></li></ol></li>${items("Parks", "Libraries", "Buses")}</ol>` +
        `<p>Exhibits</p><ol start="8" type="a">${items("Map", "Photo", "Letter")}</ol>` +
        `<p>How to register</p><p>Step 1: Fill in the form.</p><ol type="a">${items("Use black ink", "Sign it")}</ol>` +
        "<p>Step 2: Mail the form.</p><p>Bylaws</p><p>Section 1. Members</p><p>1.1. Terms</p><p>Section 2. Meetings</p>" +
        `<ul><li><p>Newark</p><ul><li><p>Ironbound</p><ul>${items("Ferry Street")}</ul></li></ul></li>${items("Trenton")}</ul>`,
    );
  });

  it.each([
    ["i.", "", '<ol type="i">'],
    ["v)", "w)", '<ol start="22" type="a">'],
    ["v)", "vi)", '<ol start="5" type="i">'],
    ["C.", "D.", '<ol start="3" type="A">'],
    ["z)", "aa)", '<ol start="26" type="a"><li><p>First</p></li></ol><p>aa) Next</p>'],
    ["(bb)", "(cc)", "<p>(bb) First</p><p>(cc) Next</p>"],
    ["XIV.", "", '<ol start="14" type="I">'],
    ["2.3.", "2.4.", "<p>2.3. First</p>"],
    ["First", "Second", "<p>First First</p>"],
  ])("reads the Word marker %s before %s", (marker, next, start) => {
    const item = (value: string, words: string) =>
      `<p style='mso-list:l0 level1 lfo1'><span><span style='mso-list:Ignore'>${value}<span>&nbsp;</span></span></span>${words}</p>`;
    pasted((e) => e.view.pasteHTML(item(marker, "First") + (next && item(next, "Next"))));
    expect(editor?.getHTML().slice(0, start.length)).toBe(start);
  });

  it("reads Word tables with merged cells, a name in the first row and line breaks", () => {
    expect(markPastedTables(fixture("word-tables.html"))?.tables).toEqual([
      {
        title: "",
        csv: 'Town,"Budget, 2027",Change\nNewark,$898 million,3%\nTrenton,"$240 million\nbefore state aid",−1%\nCamden,"""Not final""",""',
      },
      { title: "School aid by county", csv: '"",2026,2027\nEssex,10,12\n"",20,22\nBergen,30,33' },
    ]);
  });

  it("keeps lines of a cell apart", () => {
    const html = "<table><tr><td>Town<div>County</div></td><td>2027</td></tr><tr><td>12<br>34</td><td>5</td></tr></table>";
    expect(markPastedTables(html)?.tables[0].csv).toBe('"Town\nCounty",2027\n"12\n34",5');
  });

  it("keeps an empty header row for staff to fill in, and drops empty data rows", () => {
    const table = (...rows: string[]) => markPastedTables(`<table>${rows.join("")}</table>`)?.tables[0];
    const row = (a: string, b: string) => `<tr><td>${a}</td><td>${b}</td></tr>`;
    expect(table(row("", ""), row("Newark", "898"), row("", ""), row("Trenton", "240"))?.csv).toBe('"",""\nNewark,898\nTrenton,240');
    expect(table("<tr><td colspan=2>Aid</td></tr>", row("", ""), row("Newark", "898"), row("Trenton", "240")))
      .toEqual({ title: "Aid", csv: '"",""\nNewark,898\nTrenton,240' });
    expect(table("<caption>Table 1</caption><tr><td colspan=2>Aid</td></tr>", row("Town", "2027"), row("Newark", "898")))
      .toEqual({ title: "Table 1", csv: 'Aid,""\nTown,2027\nNewark,898' });
  });

  it("keeps a horizontal rule beside a pasted table", () => {
    editor = new Editor({ extensions: richTextExtensions({}), content: "<hr><p></p>" });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    const row = "<tr><td>Town</td><td>Budget</td></tr>";
    const marked = markPastedTables(`<table>${row + row}</table>`)!;
    editor.view.pasteHTML(marked.html);
    expect(splitAtTables(editor.state.doc, marked.tables)).toEqual([
      { type: "doc", content: [{ type: "horizontalRule" }] },
      marked.tables[0],
    ]);
  });

  it("goes on counting a list that a table divides", () => {
    editor = new Editor({
      extensions: richTextExtensions({}),
      content: '<ol start="3" type="a"><li><p>One</p></li><li><p>Two</p></li><li><p>Three</p></li></ol>',
    });
    editor.commands.setTextSelection(editor.state.doc.textContent.indexOf("Two") + 9);
    expect(editor.state.selection.$from.parent.textContent).toBe("Two");
    editor.commands.setTextSelection(editor.state.selection.$from.end());
    const row = "<tr><td>Town</td><td>Budget</td></tr>";
    const marked = markPastedTables(`<table>${row + row}</table>`)!;
    editor.view.pasteHTML(marked.html);
    const [before, table, after] = splitAtTables(editor.state.doc, marked.tables)!;
    expect(before).toMatchObject({ content: [{ attrs: { start: 3, type: "a" }, content: [{}, {}] }] });
    expect(table).toEqual(marked.tables[0]);
    expect(after).toMatchObject({ content: [{ attrs: { start: 5, type: "a" }, content: [{}] }] });
  });

  it("leaves tables that arrange a page, one row or column, and more than the grid takes as text", () => {
    const table = (rows: string, attributes = "") => `<table ${attributes}>${rows}</table>`;
    const row = "<tr><td>One</td><td>Two</td></tr>";
    expect(markPastedTables(table(row + row, "role=presentation"))).toBeNull();
    expect(markPastedTables(table(`<tr><td>${table(row + row)}</td><td>Side</td></tr>${row}`))).toBeNull();
    expect(markPastedTables(table(row))).toBeNull();
    expect(markPastedTables(table("<tr><td>One</td></tr><tr><td>Two</td></tr>"))).toBeNull();
    expect(markPastedTables(table(row.repeat(102)))).toBeNull();
    expect(markPastedTables(table(`<tr>${"<td>x</td>".repeat(13)}</tr>`.repeat(2)))).toBeNull();
    expect(markPastedTables(`<p>Text</p>${table(row.repeat(101))}`)?.tables).toHaveLength(1);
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
