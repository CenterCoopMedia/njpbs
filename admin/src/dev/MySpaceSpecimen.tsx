/**
 * My space inside the Boardwalk shell: the real route with a synthetic profile. A save or a change of
 * the author page answers from this file. `page=off` turns the author page off, `tier=contributor`
 * takes the right to turn it on away, and `photo=none` shows the initials.
 */
import { useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { AuthContext, type AuthContextValue } from "../context/AuthContext";
import type { Principal } from "../../../packages/content-core/src/rbac";
import type { AuthorPagePostSummary, SelfAuthorProfile } from "../lib/functions";
import { AuthorProfileRoute } from "../routes/AuthorProfileRoute";
import { ShellLayout } from "../routes/ShellLayout";
import type { RouteHandle } from "../routes/buildRoutes";
import { ShellProvider, type ShellData } from "../routes/ShellContext";
import { galleryJsonResponse } from "./gallery-media-transport";

const PORTRAIT = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400"><rect width="400" height="400" fill="#b9cbd8"/><path d="M40 400c10-110 70-150 160-150s150 40 160 150z" fill="#2b4a6b"/><circle cx="200" cy="165" r="80" fill="#c98f6b"/><path d="M118 165c0-70 40-100 82-100s86 30 82 104c-20-40-50-56-86-56s-62 16-78 52z" fill="#3a2a22"/></svg>',
)}`;

const POSTS: AuthorPagePostSummary[] = [
  { id: "tides", headline: "Shore towns prepare for a winter of higher tides", publishDate: "2026-12-18" },
  { id: "reservoir", headline: "Why the reservoir is low after a wet fall", publishDate: "2026-12-11" },
  { id: "heating", headline: "What a colder winter means for heating bills", publishDate: "2026-12-04" },
  { id: "oysters", headline: "The last oyster crew on the bay", publishDate: "2026-11-20" },
];

const params = new URLSearchParams(window.location.search);

const START: SelfAuthorProfile = {
  authorId: "au_00000000000000000000000000000001",
  displayName: "Jordan Avery",
  jobTitle: "Environment reporter",
  bio: "Covers the shore, the climate and the people who work on both. Grew up two blocks from the bay.",
  photo:
    params.get("photo") === "none"
      ? null
      : {
          assetId: "fixture-portrait",
          url: PORTRAIT,
          mimeType: "image/png",
          width: 400,
          height: 400,
          sizeBytes: 2048,
          focalX: 0.5,
          focalY: 0.4,
          credit: null,
          rightsBasis: "own-photo",
          attestedAt: "2026-12-01T15:00:00.000Z",
        },
  links: { bluesky: { handle: "jordan.example.org", url: "https://bsky.app/profile/jordan.example.org" } },
  pinnedPostId: "reservoir",
  hiddenPostIds: [],
  visibility: params.get("page") === "off" ? "private" : "published",
  slug: "jordan-avery",
  previousSlugs: [],
  publishedAt: null,
  withdrawnAt: null,
  withdrawnReason: null,
  version: 3,
  updatedAt: "2026-12-20T15:00:00.000Z",
  staffStatus: "active",
  publicPath: "/authors/jordan-avery/",
};

function useProfileFixture() {
  // Installed once for this isolated specimen document.
  useState(() => {
    const original = window.fetch;
    let stored = START;
    window.fetch = async (input, init) => {
      const endpoint = String(input).split("/").at(-1);
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>;
      if (endpoint === "cmsListAuthorPagePosts")
        return galleryJsonResponse({ apiVersion: 1, success: true, posts: POSTS, nextCursor: null });
      if (endpoint === "cmsUpdateAuthorProfile" || endpoint === "cmsSetAuthorProfileVisibility") {
        // The photo stays as it is: an update names only its id and the crop.
        stored = { ...stored, ...body, photo: stored.photo, version: stored.version + 1 } as SelfAuthorProfile;
      } else if (endpoint !== "cmsGetAuthorProfile") return original(input, init);
      return galleryJsonResponse({ apiVersion: 1, success: true, profile: stored });
    };
  });
}

const principal: Principal = {
  id: "gallery-author",
  grants: params.get("tier") === "contributor" ? [{ role: "contributor" }] : [{ role: "editor", sections: ["news"] }],
};
const user = { uid: "gallery-author", email: "jordan@example.org", displayName: "Jordan Avery" };
const unavailable = async () => {
  throw new Error("The gallery has no sign-in.");
};
const auth = {
  state: { status: "signed-in", user, principal, userDoc: { displayName: user.displayName, email: user.email } },
  signIn: unavailable,
  signInWithEmail: unavailable,
  createAccount: unavailable,
  requestAccess: unavailable,
  resetPassword: unavailable,
  signOut: unavailable,
  getIdToken: async () => "local-gallery-fixture",
} as unknown as AuthContextValue;
const shell: ShellData = {
  principal,
  user,
  userDoc: { displayName: user.displayName, email: user.email },
  signOut: () => {},
  navigationShares: [],
};

export function MySpaceSpecimen({ handle }: { handle: RouteHandle }) {
  useProfileFixture();
  const [router] = useState(() =>
    createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellLayout />,
          children: [{ path: "account/profile", element: <AuthorProfileRoute />, handle }],
        },
      ],
      { initialEntries: ["/account/profile"] },
    ),
  );
  return (
    <AuthContext.Provider value={auth}>
      <ShellProvider value={shell}>
        <RouterProvider router={router} />
      </ShellProvider>
    </AuthContext.Provider>
  );
}
