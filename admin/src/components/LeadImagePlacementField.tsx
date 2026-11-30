import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import postIndexCardStyles from "../../../site/src/styles/post-index-card.css?inline";
import { escapeHtml } from "../../../packages/content-core/src/content-model";
import { renderHomeEditorialHero } from "../../../packages/content-core/src/home-editorial-render";
import { homeShelfCardMedia } from "../../../packages/content-core/src/home-curated-render";
import type { HomeHeroCard } from "../../../packages/content-core/src/home-hero";
import {
  isLeadImagePlacement, LEAD_IMAGE_FIT_BACKGROUND_IDS, LEAD_IMAGE_FIT_BACKGROUNDS, placedLeadImageStyle,
  type LeadImageFitBackground, type LeadImagePlacement,
} from "../../../packages/content-core/src/lead-image-placement";
import { mediaPreviewUrl } from "../lib/media-image";
import { FocalPointControl } from "./FocalPointControl";
import { HomePreviewFrame } from "./HomePreviewFrame";
import type { MediaPickerLoader } from "./MediaPickerDialog";
import { useResolvedMediaAsset } from "./useResolvedMediaAsset";
import { Select } from "./ui/Primitives";
import "./lead-image-placement-field.css";

const DESKTOP = 1280;
const PHONE = 390;
const CENTER = { x: 0.5, y: 0.5 };

export interface LeadImagePreview { url: string; width?: number; height?: number; alt: string }

/** Each public frame that crops a lead image, drawn by the site's own renderers and CSS. */
export function leadImagePreviewFrames(image: LeadImagePreview, placement: LeadImagePlacement | undefined, title: string, summary: string) {
  const placed = { ...image, ...(placement ? { placement } : {}) };
  const lead: HomeHeroCard = { id: "lead", title: title.trim() || "Post title", summary, href: "/posts/preview/", image: placed };
  // Supporting stories hold the desktop column widths; their text is not part of the preview.
  const supports: HomeHeroCard[] = [1, 2, 3].map(index => ({ id: `support-${index}`, title: "Another story", summary: "", href: "/posts/preview/" }));
  const home = renderHomeEditorialHero([lead, ...supports]);
  const style = placedLeadImageStyle(placement);
  const listCard = `<ol class="post-index__list" style="max-width: 72rem; margin: 1rem auto; padding: 0 1rem;"><li><article class="post-index-card">
    <span class="post-index-card__media"><img src="${escapeHtml(image.url)}" alt="" width="${image.width ?? 640}" height="${image.height ?? 360}"${style ? ` style="${style}"` : ""} /></span>
    <div class="post-index-card__body"><h2>${escapeHtml(lead.title)}</h2>${summary ? `<p class="post-index-card__summary">${escapeHtml(summary)}</p>` : ""}</div>
  </article></li></ol>`;
  const storyCard = `<section class="home-shelf home-shelf--grid"><ul class="home-shelf__grid" role="list"><li><span class="home-shelf__card">
    ${homeShelfCardMedia(placed, "50vw")}<span class="home-shelf__title">${escapeHtml(lead.title)}</span></span></li></ul></section>`;
  const hideSupports = ".home-editorial__support, .home-editorial__label { visibility: hidden; }";
  return [
    { id: "home-desktop", label: "Homepage top story, desktop", viewport: DESKTOP, html: home, styles: hideSupports },
    { id: "home-phone", label: "Homepage top story, phone", viewport: PHONE, html: home, styles: ".home-editorial__support, .home-editorial__label { display: none; }" },
    { id: "story-card", label: "Homepage story card", viewport: DESKTOP, html: storyCard, styles: "" },
    { id: "list-desktop", label: "Posts list card, desktop", viewport: DESKTOP, html: listCard, styles: postIndexCardStyles },
    { id: "list-phone", label: "Posts list card, phone", viewport: PHONE, html: listCard, styles: postIndexCardStyles },
  ];
}

function ScaledFrame({ viewport, label, html, styles, onRender }: { viewport: number; label: string; html: string; styles: string; onRender?: (root: HTMLElement) => void }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ scale: 0.25, height: 0 });
  useEffect(() => {
    const measure = () => {
      if (!outer.current || !inner.current) return;
      const scale = Math.min(1, outer.current.clientWidth / viewport) || 0.25;
      const height = inner.current.offsetHeight;
      setSize(current => Math.abs(current.scale - scale) < 0.001 && current.height === height ? current : { scale, height });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (outer.current) observer.observe(outer.current);
    if (inner.current) observer.observe(inner.current);
    return () => observer.disconnect();
  }, [viewport]);
  // A picture of the public page, not a place to work: keep focus and clicks out of its links.
  return <div className="lead-image-frame__viewport" ref={outer} style={{ height: size.height * size.scale || undefined }} {...{ inert: "" }}>
    <div ref={inner} style={{ width: viewport, transform: `scale(${size.scale})`, transformOrigin: "top left" }}>
      <HomePreviewFrame html={html} title={`${label} at ${viewport} pixels`} styles={styles} onRender={onRender} />
    </div>
  </div>;
}

function Frame({ label, children }: { label: string; children: ReactNode }) {
  return <figure className="lead-image-frame"><figcaption>{label}</figcaption>{children}</figure>;
}

export function LeadImagePlacementField({ assetId, value, onChange, loadMedia, title, summary, fieldId, disabled = false }: {
  assetId: string;
  value: unknown;
  onChange: (value: LeadImagePlacement | undefined) => void;
  loadMedia?: MediaPickerLoader;
  title: string;
  summary: string;
  fieldId: string;
  disabled?: boolean;
}) {
  const asset = useResolvedMediaAsset(assetId, loadMedia);
  const placement = isLeadImagePlacement(value) ? value : undefined;
  const fit = placement?.mode === "fit";
  const focal = placement?.mode === "focal" ? { x: placement.x, y: placement.y } : CENTER;
  const backgroundId = useId();
  // The crop window follows the desktop top story's measured art frame.
  const [leadRatio, setLeadRatio] = useState<number | null>(null);
  const measureLead = useCallback((root: HTMLElement) => {
    const box = root.querySelector(".home-editorial__media")?.getBoundingClientRect();
    if (box && box.width > 0 && box.height > 0) setLeadRatio(box.width / box.height);
  }, []);
  if (!asset) return <p className="field-hint">Loading the image preview…</p>;
  const image = { url: mediaPreviewUrl(asset, DESKTOP), width: asset.width ?? undefined, height: asset.height ?? undefined, alt: "" };
  const ratio = leadRatio ?? (image.width && image.height ? image.width / image.height : 1);
  const frames = leadImagePreviewFrames(image, placement, title, summary);
  const setFocal = ({ x, y }: { x: number; y: number }) => onChange(x === 0.5 && y === 0.5 ? undefined : { mode: "focal", x, y });
  return <fieldset className="lead-image-placement" disabled={disabled}>
    <legend>How the lead image is cropped</legend>
    <p className="field-hint">Homepage stories and listing cards crop the lead image to fixed shapes. The post page shows the whole image.</p>
    <div className="lead-image-placement__modes" role="radiogroup" aria-label="Lead image crop">
      <label><input type="radio" name={`${fieldId}-mode`} checked={!fit} onChange={() => onChange(undefined)} /> Crop to fill each frame</label>
      <label><input type="radio" name={`${fieldId}-mode`} checked={fit} onChange={() => onChange({ mode: "fit", background: "paper" })} /> Show the whole image (charts and graphics)</label>
    </div>
    {placement?.mode === "fit" ? <div className="lead-image-placement__background">
      <label htmlFor={backgroundId}>Background around the image</label>
      <Select id={backgroundId} value={placement.background}
        onChange={event => onChange({ mode: "fit", background: event.target.value as LeadImageFitBackground })}>
        {LEAD_IMAGE_FIT_BACKGROUND_IDS.map(id => <option key={id} value={id}>{LEAD_IMAGE_FIT_BACKGROUNDS[id].label}</option>)}
      </Select>
    </div> : <>
      <FocalPointControl src={mediaPreviewUrl(asset, 640)} value={focal} onChange={setFocal} aspectRatio={ratio} disabled={disabled} />
      <p className="field-hint">Move the focus point onto what readers must see. The frames below update as you move it.</p>
    </>}
    <div className="lead-image-placement__frames" aria-label="Where the lead image appears" role="group">
      {frames.map(frame => <Frame key={frame.id} label={frame.label}>
        <ScaledFrame viewport={frame.viewport} label={frame.label} html={frame.html} styles={frame.styles}
          onRender={frame.id === "home-desktop" ? measureLead : undefined} />
      </Frame>)}
      <Frame label="Post page">
        <img className="lead-image-frame__whole" src={image.url} width={image.width} height={image.height} alt="" />
      </Frame>
    </div>
  </fieldset>;
}
