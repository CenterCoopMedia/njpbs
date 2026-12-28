import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TranscriptEditor } from "../src/components/TranscriptEditor";
import { HttpError } from "../src/lib/functions";
import type { TranscriptResponse } from "../src/lib/video-production";
vi.mock("../src/lib/functions", () => ({ HttpError: class extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } } }));
afterEach(cleanup);
const response: TranscriptResponse = { success: true, cached: true, transcript: { state: "ready", editRevision: 3, totalSegments: 1, speakerIds: ["unknown", "spk_0"], speakerNames: { spk_0: "Alex" } }, segments: [{ index: 0, speaker: "unknown", startSeconds: 1, endSeconds: 3, text: "Example passage", speakerUncertain: true, overlappingSpeech: true }], nextCursor: null };
function setup(value = response, onSave = vi.fn().mockResolvedValue(response)) {
 const props = { response: value, onSave, onAlign: vi.fn().mockResolvedValue({ state: "queued", timingBasis: "viewing-copy-elapsed", requestId: "a".repeat(64) }),
  onCancelAlignment: vi.fn().mockResolvedValue({ state: "cancelled", timingBasis: "viewing-copy-elapsed", requestId: "a".repeat(64) }),
  canEdit: true, disabled: false, onSeek: vi.fn(), onSaved: vi.fn(), onReload: vi.fn(), onDirtyChange: vi.fn(), onSavingChange: vi.fn(), onEditingChange: vi.fn(), onSelectPassage: vi.fn(), canSelectPassage: () => true };
 return { ...render(<TranscriptEditor {...props} />), props };
}
describe("broadcast transcript review", () => {
 it("requires all passages and an explicit audio check, then sends only the review revision", async () => {
  const onSave = vi.fn().mockResolvedValue(response);
  const view = setup({ ...response, nextCursor: "next", transcript: { ...response.transcript, totalSegments: 2 } }, onSave);
  expect(screen.getByRole("checkbox")).toBeDisabled();
  view.rerender(<TranscriptEditor {...view.props} response={response} />);
  expect(screen.getByRole("button", { name: "Mark transcript reviewed" })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Mark transcript reviewed" })); });
  expect(onSave).toHaveBeenCalledWith({ revision: 3, reviewed: true });
 });
 it("names a passage where a phrase comes again and again", () => {
  const word = (confidence: number) => ({ startSeconds: 1, endSeconds: 2, text: "here", confidence });
  const marked = (confidence: number, loopedWords?: number) => ({ ...response, transcript: { ...response.transcript, loopedWords }, segments: [{ ...response.segments![0], words: [word(0.9), word(confidence)] }] });
  const view = setup(marked(0, 12));
  expect(screen.getByText(/Phrase repeats, check the video/)).toBeInTheDocument();
  // A paid service can give a word the confidence 0 too.
  for (const other of [marked(0.1, 12), marked(0)]) {
   view.rerender(<TranscriptEditor {...view.props} response={other} />);
   expect(screen.queryByText(/Phrase repeats/)).not.toBeInTheDocument();
  }
 });
 it("puts a known spelling in the text with one click, and saves it only when staff save", async () => {
  const segment = { ...response.segments![0], text: "We met Ada Exampel and Ada Exampelton.", nameSuggestions: [{ from: "Ada Exampel", to: "Ada Example" }] };
  const view = setup({ ...response, segments: [segment] });
  view.rerender(<TranscriptEditor {...view.props} canEdit={false} />);
  expect(screen.queryByRole("button", { name: /Change .*Exampel/ })).not.toBeInTheDocument();
  view.rerender(<TranscriptEditor {...view.props} />);
  fireEvent.click(screen.getByRole("button", { name: "Change “Ada Exampel” to “Ada Example”" }));
  expect(screen.getByRole("textbox", { name: "Passage 1" })).toHaveValue("We met Ada Example and Ada Exampelton.");
  expect(screen.queryByRole("button", { name: /Change .*Exampel/ })).not.toBeInTheDocument();
  expect(view.props.onSave).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save transcript" })); });
  expect(view.props.onSave).toHaveBeenCalledWith(expect.objectContaining({ segments: [{ index: 0, text: "We met Ada Example and Ada Exampelton.", speaker: "unknown" }] }));
 });
 it("marks a name that Boardwalk changed, and gives the old words back with one click", async () => {
  const segment = { ...response.segments![0], text: "Example met Example and Exampleton.", correctedNames: [{ from: "Exampel", to: "Example", places: [1] }] };
  const view = setup({ ...response, segments: [segment] });
  const marks = () => [...document.querySelectorAll("mark")].map((mark) => mark.previousSibling?.textContent);
  expect(marks()).toEqual(["Example met "]);
  view.rerender(<TranscriptEditor {...view.props} canEdit={false} />);
  expect(screen.queryByRole("button", { name: /Undo/ })).not.toBeInTheDocument();
  view.rerender(<TranscriptEditor {...view.props} />);
  fireEvent.click(screen.getByRole("button", { name: "Undo “Example”, was “Exampel”" }));
  expect(screen.getByRole("textbox", { name: "Passage 1" })).toHaveValue("Example met Exampel and Exampleton.");
  expect(screen.queryByRole("button", { name: /Undo/ })).not.toBeInTheDocument();
  expect(view.props.onSave).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save transcript" })); });
  expect(view.props.onSave).toHaveBeenCalledWith(expect.objectContaining({ segments: [{ index: 0, text: "Example met Exampel and Exampleton.", speaker: "unknown" }] }));
 });
 it("keeps the other changed names when the old words of one come back", () => {
  const segment = { ...response.segments![0], text: "Example met Example.", correctedNames: [{ from: "Exampel", to: "Example", places: [0] }, { from: "Exemple", to: "Example", places: [1] }] };
  setup({ ...response, segments: [segment] });
  fireEvent.click(screen.getByRole("button", { name: "Undo “Example”, was “Exampel”" }));
  expect(screen.getByRole("textbox", { name: "Passage 1" })).toHaveValue("Exampel met Example.");
  fireEvent.click(screen.getByRole("button", { name: "Undo “Example”, was “Exemple”" }));
  expect(screen.getByRole("textbox", { name: "Passage 1" })).toHaveValue("Exampel met Exemple.");
  expect(screen.queryByRole("button", { name: /Undo/ })).not.toBeInTheDocument();
 });
 it("offers no Undo after a person changed the text of the passage", () => {
  const segment = { ...response.segments![0], text: "Example met Example.", correctedNames: [{ from: "Exampel", to: "Example", places: [0] }, { from: "Exemple", to: "Example", places: [1] }] };
  setup({ ...response, segments: [segment] });
  fireEvent.click(screen.getByRole("button", { name: "Edit transcript" }));
  const type = (value: string) => fireEvent.change(screen.getByRole("textbox", { name: "Passage 1" }), { target: { value } });
  const undos = () => screen.queryAllByRole("button", { name: /Undo “/ }).length;
  expect(undos()).toBe(2);
  // The same number of equal names, in other places.
  type("Someone met Example. Example arrived.");
  expect(undos()).toBe(0);
  type("Example met Example.");
  expect(undos()).toBe(2);
  fireEvent.click(screen.getByRole("button", { name: "Undo “Example”, was “Exampel”" }));
  expect(undos()).toBe(1);
  type("Example met Example.");
  expect(undos()).toBe(0);
 });
 it("keeps unknown voices unassigned and saves named-speaker roles with changed passages", async () => {
  const { props } = setup();
  expect(screen.getByText("Speaker uncertain · Overlapping speech")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Edit transcript" }));
  expect(screen.queryByRole("textbox", { name: "Unknown speaker name" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Rename speakers" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Speaker 1 title or affiliation" }), { target: { value: "Reporter" } });
  fireEvent.click(screen.getByRole("button", { name: "Edit transcript" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Speaker for passage 1" }), { target: { value: "spk_0" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save transcript" })); });
  expect(props.onSave).toHaveBeenCalledWith({ revision: 3, speakerNames: {}, speakerRoles: { spk_0: "Reporter" }, segments: [{ index: 0, text: "Example passage", speaker: "spk_0" }] });
 });
 it("preserves review conflicts and never shows raw errors", async () => {
  setup(response, vi.fn().mockRejectedValue(new HttpError(409, "private provider detail")));
  fireEvent.click(screen.getByRole("checkbox"));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Mark transcript reviewed" })); });
  expect(screen.getByRole("button", { name: "Mark transcript reviewed" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Reload saved transcript" })).toBeEnabled();
  expect(screen.queryByText(/private provider/)).not.toBeInTheDocument();
 });
 it("approves the loaded caption version once and shows who approved it", async () => {
  const version = "c".repeat(64);
  const onSave = vi.fn().mockResolvedValue(response);
  const view = setup({ ...response, nextCursor: "next", transcript: { ...response.transcript, totalSegments: 2, captionVersion: version, captionApproval: null } }, onSave);
  expect(screen.getByRole("button", { name: "Approve captions" })).toBeDisabled();
  view.rerender(<TranscriptEditor {...view.props} response={{ ...response, transcript: { ...response.transcript, captionVersion: version, captionApproval: null } }} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve captions" })); });
  expect(onSave).toHaveBeenCalledWith({ revision: 3, approveCaptions: version });
  const approval = { contentHash: version, approvedBy: "private-uid", approvedByName: "Alex", approvedAt: "2026-12-18T16:00:00Z" };
  view.rerender(<TranscriptEditor {...view.props} response={{ ...response, transcript: { ...response.transcript, captionVersion: version, captionApproval: approval } }} />);
  expect(screen.getByText(/This caption version is approved by Alex/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Approve captions" })).not.toBeInTheDocument();
  view.rerender(<TranscriptEditor {...view.props} response={{ ...response, transcript: { ...response.transcript, captionVersion: "d".repeat(64), captionApproval: approval } }} />);
  expect(screen.getByText(/The captions changed after the last approval/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Approve captions" })).toBeEnabled();
 });
 it("shows review name and revision, and passes the saved passage for clipping", () => {
  const { props } = setup({ ...response, transcript: { ...response.transcript, reviewedRevision: 3, reviewedByName: "Alex", reviewedBy: "private-uid", reviewedAt: "2026-09-15T16:00:00Z" } });
  expect(screen.getByText(/Revision 3 checked by Alex/)).toBeInTheDocument();
  expect(screen.queryByText(/private-uid/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Passage 1 actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Use passage 1 as clip" }));
  expect(props.onSelectPassage).toHaveBeenCalledWith(response.segments![0]);
 });
 it("queues corrected-word timing only after the current revision is reviewed", async () => {
  const reviewed = { ...response, transcript: { ...response.transcript, id: "b".repeat(64), reviewedRevision: 3 },
   segments: [{ ...response.segments![0], overlappingSpeech: false }] };
  const { props } = setup(reviewed);
  expect(screen.getByText(/model estimates in elapsed viewing-copy time/)).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Align corrected words" })); });
  expect(props.onAlign).toHaveBeenCalledWith(false);
  expect(props.onSaved).toHaveBeenCalledWith(expect.objectContaining({ transcript: expect.objectContaining({
   alignment: expect.objectContaining({ state: "queued" }),
  }) }));
 });
 it("does not offer alignment when every untimed passage is ineligible", () => {
  const reviewed = { ...response, segments: [
    { ...response.segments![0], overlappingSpeech: true },
    { ...response.segments![0], index: 1, startSeconds: 4, endSeconds: 5, text: "" },
    { ...response.segments![0], index: 2, startSeconds: 6, endSeconds: 187, text: "Too long", overlappingSpeech: false },
   ], transcript: { ...response.transcript, id: "b".repeat(64), reviewedRevision: 3, totalSegments: 3 } };
  setup(reviewed);
  expect(screen.queryByRole("button", { name: "Align corrected words" })).not.toBeInTheDocument();
  expect(screen.getByText(/cannot be aligned automatically/)).toBeInTheDocument();
 });
 it("uses the saved remaining count after a partial alignment output", () => {
  const unavailable = { ...response, transcript: { ...response.transcript, id: "b".repeat(64),
   reviewedRevision: 3, alignment: { state: "unavailable" as const,
    timingBasis: "viewing-copy-elapsed" as const, requestId: "a".repeat(64), revision: 3,
    eligiblePassages: 0, unavailablePassages: 1 } },
   segments: [{ ...response.segments![0], overlappingSpeech: false }] };
  setup(unavailable);
  expect(screen.queryByRole("button", { name: "Retry word alignment" })).not.toBeInTheDocument();
  expect(screen.getByText(/cannot be aligned automatically/)).toBeInTheDocument();
 });
 it("treats an empty word token as missing timing, like the server", () => {
  const reviewed = { ...response, transcript: { ...response.transcript, id: "b".repeat(64), reviewedRevision: 3 },
   segments: [{ ...response.segments![0], text: "a b", overlappingSpeech: false, words: [
    { text: "a", startSeconds: 1, endSeconds: 1.4 },
    { text: "", startSeconds: 1.4, endSeconds: 1.5 },
    { text: "b", startSeconds: 1.5, endSeconds: 2 },
   ] }] };
  setup(reviewed);
  expect(screen.getByRole("button", { name: "Align corrected words" })).toBeEnabled();
 });
 it("counts a short word that has a place but no length as timed, like the server", () => {
  setup({ ...response, transcript: { ...response.transcript, id: "b".repeat(64), reviewedRevision: 3 },
   segments: [{ ...response.segments![0], text: "years the United", overlappingSpeech: false, words: [
    { text: "years", startSeconds: 1, endSeconds: 1.4 },
    { text: "the", startSeconds: 1.4, endSeconds: 1.4 },
    { text: "United", startSeconds: 1.4, endSeconds: 2 },
   ] }] });
  expect(screen.getByText("Every passage has saved word timing. No alignment is needed.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Align corrected words" })).not.toBeInTheDocument();
 });
 it("uses the existing review action for an alignment candidate", async () => {
  const candidate = { ...response, transcript: { ...response.transcript, id: "b".repeat(64), alignment: {
   state: "review_required" as const, timingBasis: "viewing-copy-elapsed" as const, requestId: "a".repeat(64), revision: 3,
  } } };
  const onSave = vi.fn().mockResolvedValue(candidate);
  setup(candidate, onSave);
  expect(screen.getByText(/timing candidate cleared the earlier review record/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: "I checked the entire transcript and estimated word timing against the audio" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Mark transcript and timing reviewed" })); });
  expect(onSave).toHaveBeenCalledWith({ revision: 3, reviewed: true });
 });
 it("cancels an active alignment and keeps an unconfirmed error recoverable", async () => {
  const active = { ...response, transcript: { ...response.transcript, alignment: { state: "processing" as const,
   timingBasis: "viewing-copy-elapsed" as const, requestId: "a".repeat(64), revision: 3 } } };
  const { props } = setup(active);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel word alignment" })); });
  expect(props.onCancelAlignment).toHaveBeenCalledWith("a".repeat(64));
  expect(props.onSaved).toHaveBeenCalledWith(expect.objectContaining({ transcript: expect.objectContaining({
   alignment: expect.objectContaining({ state: "cancelled" }),
  }) }));
 });
 it("offers an explicit retry when an alignment becomes stale", async () => {
  const stale = { ...response, transcript: { ...response.transcript, id: "b".repeat(64), reviewedRevision: 3,
   alignment: { state: "stale" as const, timingBasis: "viewing-copy-elapsed" as const,
    requestId: "a".repeat(64), revision: 3 } },
   segments: [{ ...response.segments![0], overlappingSpeech: false }] };
  const { props } = setup(stale);
  expect(screen.getByText(/alignment model changed/)).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry word alignment" })); });
  expect(props.onAlign).toHaveBeenCalledWith(true);
 });
 describe("caption changes", () => {
  const caption = { index: 0, cue: 0, number: 4, text: "Example passage", startSeconds: 1, endSeconds: 3, transcriptStartSeconds: 1, transcriptEndSeconds: 3 };
  const withCaption = (changes = {}, transcript = {}): TranscriptResponse => ({ ...response,
   transcript: { ...response.transcript, durationSeconds: 60, ...transcript },
   segments: [{ ...response.segments![0], captions: [{ ...caption, ...changes }] }] });
  const open = () => {
   fireEvent.click(screen.getByRole("button", { name: "Passage 1 actions" }));
   fireEvent.click(screen.getByRole("menuitem", { name: "Edit captions in passage 1" }));
  };
  const save = () => screen.getByRole("button", { name: "Save captions" });
  it("saves the time, place and sound mark of one caption alone", async () => {
   const approval = { contentHash: "c".repeat(64), approvedBy: "uid", approvedByName: "Alex", approvedAt: "2026-12-18T16:00:00Z" };
   const { props } = setup(withCaption({}, { captionVersion: approval.contentHash, captionApproval: approval }));
   open();
   expect(screen.getByRole("textbox", { name: "Start" })).toHaveFocus();
   expect(save()).toBeDisabled();
   fireEvent.change(screen.getByRole("textbox", { name: "Start" }), { target: { value: "0:01.250" } });
   fireEvent.change(screen.getByRole("combobox", { name: "Vertical position" }), { target: { value: "top" } });
   fireEvent.change(screen.getByRole("combobox", { name: "Horizontal position" }), { target: { value: "left" } });
   fireEvent.click(screen.getByRole("checkbox", { name: "This caption describes a sound" }));
   expect(screen.getByText("Unsaved changes · 1 changed caption.")).toBeInTheDocument();
   expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
   await act(async () => { fireEvent.click(save()); });
   expect(props.onSave).toHaveBeenCalledExactlyOnceWith({ revision: 3, captions: [
    { index: 0, cue: 0, startMs: 1250, endMs: 3000, position: "top-left", sound: true } ] });
   expect(screen.getByText(/The earlier approval ended, so approve the captions again/)).toBeInTheDocument();
   expect(screen.getByRole("button", { name: "Passage 1 actions" })).toHaveFocus();
  });
  it("moves focus to Edit transcript when the saved passage is not loaded any more", async () => {
   const view = setup(withCaption());
   open();
   fireEvent.change(screen.getByRole("combobox", { name: "Vertical position" }), { target: { value: "top" } });
   view.props.onSaved.mockImplementation(() => view.rerender(<TranscriptEditor {...view.props} response={{ ...withCaption(), segments: [] }} />));
   await act(async () => { fireEvent.click(save()); });
   expect(screen.queryByRole("button", { name: "Passage 1 actions" })).not.toBeInTheDocument();
   expect(screen.getByRole("button", { name: "Edit transcript" })).toHaveFocus();
  });
  it.each([
   ["soon", /Enter times as seconds/], ["0:03", /must end after it starts/], ["0:59", /must end after it starts/],
  ])("does not save a start of %s", (value, message) => {
   const { props } = setup(withCaption());
   open();
   fireEvent.change(screen.getByRole("textbox", { name: "Start" }), { target: { value } });
   expect(screen.getByRole("alert")).toHaveTextContent(message);
   expect(screen.getByRole("textbox", { name: "Start" })).toHaveAccessibleDescription(message);
   expect(save()).toBeDisabled();
   expect(props.onSave).not.toHaveBeenCalled();
  });
  it("does not save an end after the video", () => {
   setup(withCaption());
   open();
   fireEvent.change(screen.getByRole("textbox", { name: "End" }), { target: { value: "1:01" } });
   expect(screen.getByRole("alert")).toHaveTextContent("The caption must end before the video ends, at 00:01:00.000.");
  });
  it("shows saved changes in the passage and resets them to the transcript", async () => {
   const { props } = setup(withCaption({ position: "middle-right", sound: true, startSeconds: 1.5, text: "[Example passage]" }));
   expect(screen.getByText("Caption 4: middle right, 0:01.5 to 0:03, sound")).toBeInTheDocument();
   open();
   fireEvent.click(screen.getByRole("button", { name: "Reset caption 4" }));
   await act(async () => { fireEvent.click(save()); });
   expect(props.onSave).toHaveBeenCalledWith({ revision: 3, captions: [
    { index: 0, cue: 0, startMs: 1000, endMs: 3000, position: "bottom-center", sound: false } ] });
  });
  it("keeps words and captions apart, and keeps the changes when a save fails", async () => {
   const onSave = vi.fn().mockRejectedValue(new HttpError(503, "offline"));
   setup(withCaption(), onSave);
   fireEvent.click(screen.getByRole("button", { name: "Edit transcript" }));
   fireEvent.click(screen.getByRole("button", { name: "Passage 1 actions" }));
   expect(screen.queryByRole("menuitem", { name: /Edit captions/ })).not.toBeInTheDocument();
   fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
   fireEvent.click(screen.getByRole("button", { name: "Cancel edits" }));
   open();
   expect(screen.getByRole("button", { name: "Edit transcript" })).toBeDisabled();
   expect(screen.getByRole("button", { name: "Rename speakers" })).toBeDisabled();
   fireEvent.change(screen.getByRole("combobox", { name: "Vertical position" }), { target: { value: "top" } });
   await act(async () => { fireEvent.click(save()); });
   expect(screen.getByText(/Your edits are still here/)).toBeInTheDocument();
   expect(screen.getByRole("combobox", { name: "Vertical position" })).toHaveValue("top");
  });
  it("offers no caption changes without permission or without timed text", () => {
   const view = setup(response);
   fireEvent.click(screen.getByRole("button", { name: "Passage 1 actions" }));
   expect(screen.queryByRole("menuitem", { name: /Edit captions/ })).not.toBeInTheDocument();
   fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
   view.rerender(<TranscriptEditor {...view.props} canEdit={false} response={withCaption()} />);
   fireEvent.click(screen.getByRole("button", { name: "Passage 1 actions" }));
   expect(screen.queryByRole("menuitem", { name: /Edit captions/ })).not.toBeInTheDocument();
  });
 });
});
