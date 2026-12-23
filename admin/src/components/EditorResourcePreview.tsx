import type { AdminBlock } from "../lib/block-factory";
import { useVideoMissing, VIDEO_MISSING_WARNING } from "../lib/video-rights";
import { Button } from "./ui/Primitives";
import { Icon } from "./ui/Icon";

const sourceNames: Record<string, string> = {
  spotlight_news: "NJ Spotlight News",
  pbs_featured: "Featured programs",
  pbs_more: "More programs",
  station_posts: "NJ PBS posts",
  pbs_programs: "PBS programs",
};

/** A bounded layout illustration describes configuration without inventing feed results. */
export function SectionSourcePreview({ block }: { block: AdminBlock }) {
  const data = block.data;
  if (block.type === "content_shelf")
    return (
      <div className="editor-source-summary">
        <p>
          {sourceNames[String(data.source)] ?? String(data.source ?? "Source not set")} · Up to{" "}
          {String(data.itemLimit ?? "—")} items
        </p>
        <div className="editor-source-layout" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <div key={index} className="editor-source-skeleton">
              <span>
                <Icon name="image" />
              </span>
              <div>
                <i />
                <i />
                <i />
              </div>
            </div>
          ))}
        </div>
        <p className="editor-source-note">
          <Icon name="link" />
          Source configuration<span>Layout illustration</span>
        </p>
      </div>
    );
  if (block.type === "home_newscast")
    return (
      <div className="editor-resource-summary">
        <span className="editor-resource-symbol">
          <Icon name="microphone" />
        </span>
        <div>
          <strong>NJ PBS News with Rob Nelson</strong>
          <small>Program feed · Source content is checked separately</small>
        </div>
      </div>
    );
  if (block.type === "embed")
    return (
      <div className="editor-resource-summary">
        <span className="editor-resource-symbol">
          <Icon name="play" />
        </span>
        <div>
          <strong>{String(data.caption || "Embedded media")}</strong>
          <small className="editor-resource-url">{String(data.url || "URL not set")}</small>
        </div>
      </div>
    );
  return (
    <div className="editor-resource-summary">
      <span className="editor-resource-symbol">
        <Icon name="mail" />
      </span>
      <div>
        <strong>{String(data.actionLabel || data.heading || "Newsletter signup")}</strong>
        <small>
          {Array.isArray(data.newsletterIds)
            ? data.newsletterIds.length
              ? `${data.newsletterIds.length} saved newsletter selections`
              : "Standard newsletter band"
            : data.newsletterIds == null
              ? "Standard newsletter band"
              : "Saved newsletter selection needs review"}
        </small>
      </div>
    </div>
  );
}

/** The advisory comes from the existing library check, never from a dismissible UI flag. */
export function VideoResourcePreview({ block, onInspect }: { block: AdminBlock; onInspect?: () => void }) {
  const assetId = typeof block.data.assetId === "string" ? block.data.assetId : "";
  const missing = useVideoMissing(assetId);
  return (
    <>
      <div className="editor-resource-summary editor-video-resource">
        <span className="editor-resource-symbol">
          <Icon name="play" />
        </span>
        <div>
          <strong>{String(block.data.title || "Choose a video")}</strong>
          <small>Uploaded video · Source details are checked separately</small>
        </div>
      </div>
      {missing ? (
        <div className="editor-resource-warning" role="status">
          <span>
            <Icon name="flag" />
            {VIDEO_MISSING_WARNING}
          </span>
          {onInspect ? (
            <Button size="compact" variant="ghost" onClick={onInspect}>
              Review
              <Icon name="chevron-right" />
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
