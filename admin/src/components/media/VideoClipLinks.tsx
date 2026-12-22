import { useEffect, useState } from "react";
import { Link } from "react-router";
import { mediaVideosPath } from "../../lib/routes";
import {
  listVideoClipLinks,
  type SourceMediaAssetSummary,
  type VideoClipLink,
  type VideoClipLinks,
} from "../../lib/source-media";
import { formatMediaDuration } from "../../lib/media-format";
import { videoTime } from "../../lib/video-production";
import { Icon } from "../ui/Icon";
import { InspectorSection } from "../ui/Inspector";
import { Button, InlineMessage } from "../ui/Primitives";
import "./VideoClipLinks.css";

interface VideoClipLinksProps {
  asset: SourceMediaAssetSummary;
  getIdToken: () => Promise<string>;
  /** Changes when staff save another clip, so an open list reads again. */
  savedClips?: number;
}

type Links = VideoClipLinks | "loading" | "failed";

function useClipLinks({ asset, getIdToken, savedClips }: VideoClipLinksProps) {
  const [attempt, setAttempt] = useState(0);
  const [links, setLinks] = useState<Links>("loading");
  const [reading, setReading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    // A list on screen stays until its new one arrives.
    setLinks((previous) => (typeof previous === "object" ? previous : "loading"));
    setReading(true);
    void (async () => {
      try {
        const result = await listVideoClipLinks(await getIdToken(), asset.sourceId, asset.id, controller.signal);
        if (!controller.signal.aborted) setLinks(result);
      } catch {
        if (!controller.signal.aborted) setLinks("failed");
      }
      if (!controller.signal.aborted) setReading(false);
    })();
    return () => controller.abort();
    // The token reader may be a new function on each render. The links belong to the video's file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.sourceId, asset.id, asset.fileVersion, savedClips, attempt]);
  return { links, reading, retry: () => setAttempt((value) => value + 1) };
}

/** A clip can be shorter than a second. Its exact times then take the place of two equal ones. */
function ClipRange({ start, end }: { start: number; end: number }) {
  const [from, to] = [start, end].map(formatMediaDuration);
  const exact = `${videoTime(start)} to ${videoTime(end)}`;
  return <span title={exact}>{from === to ? exact : `${from} to ${to}`}</span>;
}

function VideoRow({
  link,
  to,
  posters,
  earlierNote,
}: {
  link: VideoClipLink;
  to: string;
  posters: VideoClipLinks["posters"];
  earlierNote: string;
}) {
  const poster = posters.find((item) => item.assetId === link.id);
  return (
    <li className="layout-record">
      <span className="layout-record-mark" aria-hidden="true">
        {poster ? <img src={poster.url} alt="" /> : <Icon name="video" />}
      </span>
      <div className="layout-record-facts">
        <strong>
          <Link to={to}>{link.name}</Link>
        </strong>
        {link.inMs !== undefined && link.outMs !== undefined ? (
          <ClipRange start={link.inMs / 1000} end={link.outMs / 1000} />
        ) : null}
        {link.earlierFile ? <span>{earlierNote}</span> : null}
      </div>
    </li>
  );
}

function ClipLinkList({ show, ...props }: VideoClipLinksProps & { show: "original" | "clips" }) {
  const { links, reading, retry } = useClipLinks(props);
  const base = mediaVideosPath(props.asset.sourceId);
  let content;
  if (links === "loading") {
    content = <p>{show === "original" ? "Loading the original video…" : "Loading saved clips…"}</p>;
  } else if (links === "failed") {
    content = (
      <InlineMessage tone="error">
        <span>
          {show === "original" ? "The original video could not be loaded." : "The clips could not be loaded."}
        </span>
        <Button size="compact" onClick={retry}>
          Try again
        </Button>
      </InlineMessage>
    );
  } else if (show === "original") {
    const { original, posters } = links;
    const params = new URLSearchParams({ asset: original?.id ?? "" });
    // The range of an earlier file can point to other pictures now, so that link opens the start.
    if (original?.inMs !== undefined && !original.earlierFile) {
      params.set("t", String(original.inMs / 1000));
      // The library refuses the range if the file is replaced before staff follow the link.
      const fileVersion = props.asset.parentSource?.fileVersion;
      if (fileVersion) params.set("file", fileVersion);
    }
    content = original ? (
      <ul className="layout-records">
        <VideoRow
          link={original}
          to={`${base}?${params}`}
          posters={posters}
          earlierNote="The file of this video was replaced after the clip was saved. The clip shows the earlier file."
        />
      </ul>
    ) : (
      <p>The original video is no longer in the library.</p>
    );
  } else if (links.clips.length === 0) {
    content = <p>The library has no clip saved from this video.</p>;
  } else {
    content = (
      <>
        <ul className="layout-records">
          {links.clips.map((clip) => (
            <VideoRow
              key={clip.id}
              link={clip}
              to={`${base}?${new URLSearchParams({ asset: clip.id })}`}
              posters={links.posters}
              earlierNote="Saved from an earlier file of this video"
            />
          ))}
        </ul>
        {links.more ? <p>This video has more clips. Search the library by the video’s name to find them.</p> : null}
      </>
    );
  }
  return (
    <div
      className="video-clip-links"
      role="region"
      aria-label={show === "original" ? "Original of this clip" : "Clips saved from this video"}
      aria-busy={reading}
      tabIndex={0}
    >
      {content}
    </div>
  );
}

/** Links a saved clip to its original and a video to its saved clips, and marks each clip of an earlier file (#396). */
export function VideoClipSections(props: VideoClipLinksProps) {
  return (
    <>
      {props.asset.parentSource ? (
        <InspectorSection id="video-original" title="Original video" mountWhenOpen>
          <ClipLinkList {...props} show="original" />
        </InspectorSection>
      ) : null}
      <InspectorSection id="video-clips" title="Saved clips" defaultOpen={false} mountWhenOpen>
        <ClipLinkList {...props} show="clips" />
      </InspectorSection>
    </>
  );
}
