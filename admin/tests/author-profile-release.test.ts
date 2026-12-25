import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe("explicit public author release", () => {
  it.each([undefined, "", "false", "TRUE", "True", "1", " true "])("keeps publication paused for %s", async (value) => {
    vi.stubEnv("VITE_AUTHOR_PAGES_LIVE", value);
    vi.resetModules();
    const release = await import("../src/lib/author-profile-release");
    expect(release.AUTHOR_PAGES_LIVE).toBe(false);
    const ownPage = release.AUTHOR_PROFILE_RELEASE_COPY.selfPage;
    expect(ownPage({ canTurnOn: false, published: false }).who).toContain("not possible to turn pages on here at the moment");
    expect(release.authorPhotoActionCopy({ assetSource: "library", profileIsPublished: true, saveMode: "immediate", subject: "self" })).toContain("Saved photo changes update its public profile data");
    const publishedCopy = [ownPage({ canTurnOn: false, published: true }).effect, release.AUTHOR_PROFILE_RELEASE_COPY.adminPublishedDescription("/authors/test/")].join(" ");
    expect(publishedCopy).toContain("its public data changes too");
    expect(publishedCopy).toContain("public profile data");
    expect(publishedCopy).not.toMatch(/does not change njpbs|not available on njpbs|does not appear on njpbs/);
  });

  it("uses the same deliberate release input for publication and photo copy", async () => {
    vi.stubEnv("VITE_AUTHOR_PAGES_LIVE", "true");
    vi.resetModules();
    const release = await import("../src/lib/author-profile-release");
    expect(release.AUTHOR_PAGES_LIVE).toBe(true);
    const ownPage = release.AUTHOR_PROFILE_RELEASE_COPY.selfPage;
    expect(ownPage({ canTurnOn: true, published: false }).effect).toContain("anyone can read your name, job title, bio, photo and links");
    expect(ownPage({ canTurnOn: true, published: true }).effect).toContain("When you save a change here, the page changes too.");
    expect(release.authorPhotoActionCopy({ assetSource: "library", profileIsPublished: true, saveMode: "immediate", subject: "self" })).toContain("Saving the photo updates the public profile.");
  });
});
