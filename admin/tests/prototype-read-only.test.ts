import { describe, expect, it } from "vitest";
import { prototypeAllows } from "../src/lib/prototype-read-only";

const fn = (name: string) => `https://us-east1-njpbs-site.cloudfunctions.net/${name}`;
const body = (value: object) => JSON.stringify(value);

describe("prototype read-only guard", () => {
  it("lets reads through", () => {
    expect(prototypeAllows(fn("cmsListSourceMedia"), "POST", body({}))).toBe(true);
    expect(prototypeAllows(fn("cmsGetVideoTranscript"), "POST", body({}))).toBe(true);
    expect(prototypeAllows(fn("cmsCreateSourceMediaRead"), "POST", body({}))).toBe(true);
    expect(prototypeAllows(fn("cmsSourceVideoBin"), "POST", body({ action: "list" }))).toBe(true);
    expect(prototypeAllows("https://identitytoolkit.googleapis.com/v1/accounts:lookup", "POST", "{}")).toBe(true);
    expect(
      prototypeAllows("https://firestore.googleapis.com/google.firestore.v1.Firestore/Listen/channel?x", "POST", ""),
    ).toBe(true);
  });

  it("refuses writes, including multipurpose endpoints with a write action", () => {
    for (const name of [
      "cmsUpdateSourceMediaMetadata",
      "cmsDeleteSourceMedia",
      "cmsRequestVideoTranscript",
      "cmsRequestVideoClip",
      "cmsSaveVideoTranscript",
      "cmsReplaceMediaBinary",
      "cmsSaveMediaReview",
      "cmsPublish",
      "cmsSetMediaFavorite",
      "cmsMutateMediaComment",
      "cmsStartSourceMediaUpload",
      "cmsReportClientError",
    ]) {
      expect(prototypeAllows(fn(name), "POST", body({})), name).toBe(false);
    }
    expect(prototypeAllows(fn("cmsSourceVideoBin"), "POST", body({ action: "restore" }))).toBe(false);
    expect(prototypeAllows(fn("cmsPosts"), "POST", "not json")).toBe(false);
    expect(
      prototypeAllows("https://firestore.googleapis.com/google.firestore.v1.Firestore/Write/channel?x", "POST", ""),
    ).toBe(false);
    expect(
      prototypeAllows("https://firestore.googleapis.com/v1/projects/p/databases/(default)/documents:commit", "POST", "{}"),
    ).toBe(false);
  });
});
