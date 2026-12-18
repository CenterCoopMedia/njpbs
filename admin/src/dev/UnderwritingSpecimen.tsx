/** Local review fixture. No authentication, production requests or network writes. */
import { useMemo } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { UnderwritingSettings, type UnderwritingSettingsTransport } from "../components/UnderwritingSettings";
import { SettingsWorkspace } from "../components/SettingsWorkspace";
import type { CmsSettingsDocument } from "../lib/functions";
import type { PublicUnderwritingSettingsValues } from "../../../packages/content-core/src/public-underwriting";
import "../styles.css";
import "../cms-workspace.css";

const ID = "public-underwriting";
const initial: PublicUnderwritingSettingsValues = {
  label: "Support provided by",
  labelHref: "/sponsorship/",
  items: [
    {
      id: "fixture-education-fund",
      advertiser: "Garden State Education Fund",
      href: "https://example.org/",
      spots: ["banner", "in-article"],
      sites: ["njpbs", "spotlight"],
      startsAt: "2027-01-15T05:00:00.000Z",
      endsAt: "2027-07-01T04:00:00.000Z",
      paused: false,
      excludedTags: ["Education"],
      credit: "Supporting reporting on New Jersey schools and the communities around them.",
      inArticleAfterParagraph: 4,
      creatives: {
        billboard: { assetId: "fixture-billboard", alt: "Garden State Education Fund" },
        rectangle: { assetId: "fixture-rectangle", alt: "Garden State Education Fund" },
      },
    },
  ],
};

function Specimen() {
  const transport = useMemo<UnderwritingSettingsTransport>(() => {
    let version = 3,
      values = structuredClone(initial);
    const settings = (): CmsSettingsDocument<PublicUnderwritingSettingsValues> => ({
      schemaVersion: 1,
      version,
      values,
    });
    return {
      load: async () => ({ success: true, id: ID, found: true, settings: settings() }),
      save: async (request) => {
        values = structuredClone(request.values);
        version++;
        return { success: true, id: ID, changed: true, settings: settings() };
      },
      publish: async () => ({ success: true, id: ID, changed: false, settings: settings() }),
    };
  }, []);
  return (
    <MemoryRouter initialEntries={["/admin/settings?section=underwriting"]}>
      <main className="admin-settings" style={{ height: "100dvh" }}>
        <SettingsWorkspace
          sections={[
            {
              id: "underwriting",
              label: "Underwriting",
              group: "Public website",
              content: <UnderwritingSettings {...transport} />,
            },
          ]}
        />
      </main>
    </MemoryRouter>
  );
}
if (import.meta.env.DEV) createRoot(document.getElementById("underwriting-root")!).render(<Specimen />);
