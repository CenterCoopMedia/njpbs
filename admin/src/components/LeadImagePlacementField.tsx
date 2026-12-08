import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import postIndexCardStyles from "../../../site/src/styles/post-index-card.css?inline";
import { escapeHtml } from "../../../packages/content-core/src/content-model";
import { renderHomeEditorialHero } from "../../../packages/content-core/src/home-editorial-render";
import { homeShelfCardMedia } from "../../../packages/content-core/src/home-curated-render";
import type { HomeHeroCard } from "../../../packages/content-core/src/home-hero";
import {
  isLeadImagePlacement,
  LEAD_IMAGE_FIT_BACKGROUND_IDS,
  LEAD_IMAGE_FIT_BACKGROUNDS,
  placedLeadImageStyle,
  type LeadImageFitBackground,
  type LeadImagePlacement,
} from "../../../packages/content-core/src/lead-image-placement";
import { mediaPreviewUrl } from "../lib/media-image";
import { FocalPointControl } from "./FocalPointControl";
import { HomePreviewFrame } from "./HomePreviewFrame";
import type { MediaPickerLoader } from "./MediaPickerDialog";
import { useResolvedMediaAsset } from "./useResolvedMediaAsset";
import { Button, Select } from "./ui/Primitives";
import "./lead-image-placement-field.css";

const DESKTOP = 1280;
const PHONE = 390;
const CENTER = { x: 0.5, y: 0.5 };

export interface LeadImagePreview {
  url: string;
  width?: number;
  height?: number;
  alt: string;
}

/** Each public frame that crops a lead image, drawn by the site's own renderers and CSS. */
export function leadImagePreviewFrames(
  image: LeadImagePreview,
  placement: LeadImagePlacement | undefined,
  title: string,
  summary: string,
  topics: readonly string[] = [],
) {
  const placed = { ...image, ...(placement ? { placement } : {}) };
  const lead: HomeHeroCard = {
    id: "lead",
    title: title.trim() || "Post title",
    summary,
    href: "/posts/preview/",
    image: placed,
  };
  // Supporting stories hold the desktop column widths; their text is not part of the preview.
  const supports: HomeHeroCard[] = [1, 2, 3].map((index) => ({
    id: `support-${index}`,
    title: "Another story",
    summary: "",
    href: "/posts/preview/",
  }));
  const home = renderHomeEditorialHero([lead, ...supports]);
  const style = placedLeadImageStyle(placement);
  // The Posts page's width and card text set the card height, which the image fills.
  const listCard = `<div style="max-width: var(--wrap); margin: 0 auto; padding: 1rem var(--gutter);"><ol class="post-index__list"><li><article class="post-index-card">
    <span class="post-index-card__media"><img src="${escapeHtml(image.url)}" alt="" width="${image.width ?? 640}" height="${image.height ?? 360}"${style ? ` style="${style}"` : ""} /></span>
    <div class="post-index-card__body"><h2>${escapeHtml(lead.title)}</h2>${summary ? `<p class="post-index-card__summary">${escapeHtml(summary)}</p>` : ""}
      <p class="post-index-card__summary">By NJ PBS staff · Nov. 30, 2026</p>
      ${topics.length ? `<ul class="post-index-card__topics">${topics.map((topic) => `<li><a>${escapeHtml(topic)}</a></li>`).join("")}</ul>` : ""}</div>
  </article></li></ol></div>`;
  const storyCard = `<section class="home-shelf home-shelf--grid"><ul class="home-shelf__grid" role="list"><li><span class="home-shelf__card">
    ${homeShelfCardMedia(placed, "50vw")}<span class="home-shelf__title">${escapeHtml(lead.title)}</span></span></li></ul></section>`;
  const hideSupports = ".home-editorial__support, .home-editorial__label { visibility: hidden; }";
  return [
    {
      id: "home-desktop",
      label: "Homepage top story, desktop",
      viewport: DESKTOP,
      html: home,
      styles: hideSupports,
      media: ".home-editorial__media",
    },
    {
      id: "home-phone",
      label: "Homepage top story, phone",
      viewport: PHONE,
      html: home,
      styles: ".home-editorial__support, .home-editorial__label { display: none; }",
      media: ".home-editorial__media",
    },
    {
      id: "story-card",
      label: "Homepage story card",
      viewport: DESKTOP,
      html: storyCard,
      styles: "",
      media: ".home-shelf__media",
    },
    {
      id: "list-desktop",
      label: "Posts list card, desktop",
      viewport: DESKTOP,
      html: listCard,
      styles: postIndexCardStyles,
      media: ".post-index-card__media",
    },
    {
      id: "list-phone",
      label: "Posts list card, phone",
      viewport: PHONE,
      html: listCard,
      styles: postIndexCardStyles,
      media: ".post-index-card__media",
    },
  ];
}

function ScaledFrame({
  viewport,
  label,
  html,
  styles,
  onRender,
}: {
  viewport: number;
  label: string;
  html: string;
  styles: string;
  onRender?: (root: HTMLElement) => void;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ scale: 0.25, height: 0 });
  useEffect(() => {
    const measure = () => {
      if (!outer.current || !inner.current) return;
      const scale = Math.min(1, outer.current.clientWidth / viewport) || 0.25;
      const height = inner.current.offsetHeight;
      setSize((current) =>
        Math.abs(current.scale - scale) < 0.001 && current.height === height ? current : { scale, height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (outer.current) observer.observe(outer.current);
    if (inner.current) observer.observe(inner.current);
    return () => observer.disconnect();
  }, [viewport]);
  // A picture of the public page, not a place to work: keep focus and clicks out of its links.
  return (
    <div
      className="lead-image-frame__viewport"
      ref={outer}
      style={{ height: size.height * size.scale || undefined }}
      {...{ inert: "" }}
    >
      <div ref={inner} style={{ width: viewport, transform: `scale(${size.scale})`, transformOrigin: "top left" }}>
        <HomePreviewFrame html={html} title={`${label} at ${viewport} pixels`} styles={styles} onRender={onRender} />
      </div>
    </div>
  );
}

function Frame({ label, children }: { label: string; children: ReactNode }) {
  return (
    <figure className="lead-image-frame">
      <figcaption>{label}</figcaption>
      {children}
    </figure>
  );
}

/** Fonts and images settle after the first render and change text-sized frames, so keep measuring. */
export function watchFrameRatio(
  root: HTMLElement,
  selector: string,
  onRatio: (ratio: number) => void,
): (() => void) | undefined {
  const element = root.querySelector(selector);
  if (!element) return undefined;
  const measure = () => {
    const box = element.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) onRatio(box.width / box.height);
  };
  measure();
  const Observer = root.ownerDocument.defaultView?.ResizeObserver;
  if (!Observer) return undefined;
  const observer = new Observer(measure);
  observer.observe(element);
  return () => observer.disconnect();
}

/** Until a frame is measured, the crop window matches the image and crops nothing. */
function sourceRatio(image: LeadImagePreview | null): number {
  return image?.width && image.height ? image.width / image.height : 1;
}

function PreviewUnavailable({ focal, onReset }: { focal: boolean; onReset: () => void }) {
  return (
    <div className="lead-image-placement__unavailable" role="status">
      <p className="field-hint">
        The image preview is loading or not available. You can still choose how the image is cropped.
      </p>
      {focal ? <Button onClick={onReset}>Reset to center</Button> : null}
    </div>
  );
}

function FitBackground({
  value,
  onChange,
}: {
  value: LeadImageFitBackground;
  onChange: (value: LeadImageFitBackground) => void;
}) {
  const id = useId();
  return (
    <div className="lead-image-placement__background">
      <label htmlFor={id}>Background around the image</label>
      <Select id={id} value={value} onChange={(event) => onChange(event.target.value as LeadImageFitBackground)}>
        {LEAD_IMAGE_FIT_BACKGROUND_IDS.map((option) => (
          <option key={option} value={option}>
            {LEAD_IMAGE_FIT_BACKGROUNDS[option].label}
          </option>
        ))}
      </Select>
    </div>
  );
}

export function LeadImagePlacementField({
  assetId,
  value,
  onChange,
  loadMedia,
  title,
  summary,
  topics = [],
  fieldId,
  disabled = false,
}: {
  assetId: string;
  value: unknown;
  onChange: (value: LeadImagePlacement | undefined) => void;
  loadMedia?: MediaPickerLoader;
  title: string;
  summary: string;
  topics?: readonly string[];
  fieldId: string;
  disabled?: boolean;
}) {
  const asset = useResolvedMediaAsset(assetId, loadMedia);
  const placement = isLeadImagePlacement(value) ? value : undefined;
  const fit = placement?.mode === "fit";
  const focal = placement?.mode === "focal" ? { x: placement.x, y: placement.y } : CENTER;
  const windowId = useId();
  // Frames crop different axes, so staff pick which measured frame the crop window draws.
  const [windowFrame, setWindowFrame] = useState("home-desktop");
  const [ratios, setRatios] = useState<Readonly<Record<string, number>>>({});
  const image = asset
    ? {
        url: mediaPreviewUrl(asset, DESKTOP),
        width: asset.width ?? undefined,
        height: asset.height ?? undefined,
        alt: "",
      }
    : null;
  const frames = image ? leadImagePreviewFrames(image, placement, title, summary, topics) : [];
  const frameMedia = frames.map((frame) => `${frame.id}:${frame.media}`).join("|");
  const measures = useMemo(
    () =>
      Object.fromEntries(
        frameMedia
          .split("|")
          .filter(Boolean)
          .map((entry) => {
            const [id, selector] = entry.split(":");
            return [
              id,
              (root: HTMLElement) =>
                watchFrameRatio(root, selector, (ratio) =>
                  setRatios((current) => (current[id] === ratio ? current : { ...current, [id]: ratio })),
                ),
            ];
          }),
      ),
    [frameMedia],
  );
  const ratio = ratios[windowFrame] ?? sourceRatio(image);
  const setFocal = ({ x, y }: { x: number; y: number }) =>
    onChange(x === 0.5 && y === 0.5 ? undefined : { mode: "focal", x, y });
  return (
    <fieldset className="lead-image-placement" disabled={disabled}>
      <legend>How the lead image is cropped</legend>
      <p className="field-hint">
        Homepage stories and listing cards crop the lead image to fixed shapes. The post page shows the whole image.
      </p>
      <div className="lead-image-placement__modes" role="radiogroup" aria-label="Lead image crop">
        <label>
          <input type="radio" name={`${fieldId}-mode`} checked={!fit} onChange={() => onChange(undefined)} /> Crop to
          fill each frame
        </label>
        <label>
          <input
            type="radio"
            name={`${fieldId}-mode`}
            checked={fit}
            onChange={() => onChange({ mode: "fit", background: "paper" })}
          />{" "}
          Show the whole image (charts and graphics)
        </label>
      </div>
      {!asset ? <PreviewUnavailable focal={placement?.mode === "focal"} onReset={() => onChange(undefined)} /> : null}
      {placement?.mode === "fit" ? (
        <FitBackground value={placement.background} onChange={(background) => onChange({ mode: "fit", background })} />
      ) : asset ? (
        <>
          <div className="lead-image-placement__background">
            <label htmlFor={windowId}>Crop window shows</label>
            <Select id={windowId} value={windowFrame} onChange={(event) => setWindowFrame(event.target.value)}>
              {frames.map((frame) => (
                <option key={frame.id} value={frame.id}>
                  {frame.label}
                </option>
              ))}
            </Select>
          </div>
          <FocalPointControl
            src={mediaPreviewUrl(asset, 640)}
            value={focal}
            onChange={setFocal}
            aspectRatio={ratio}
            disabled={disabled}
          />
          <p className="field-hint">
            Move the focus point onto what readers must see. One focus point applies to every frame; the frames below
            update as you move it.
          </p>
        </>
      ) : null}
      {image ? (
        <div className="lead-image-placement__frames" aria-label="Where the lead image appears" role="group">
          {frames.map((frame) => (
            <Frame key={frame.id} label={frame.label}>
              <ScaledFrame
                viewport={frame.viewport}
                label={frame.label}
                html={frame.html}
                styles={frame.styles}
                onRender={measures[frame.id]}
              />
            </Frame>
          ))}
          <Frame label="Post page">
            <img className="lead-image-frame__whole" src={image.url} width={image.width} height={image.height} alt="" />
          </Frame>
        </div>
      ) : null}
    </fieldset>
  );
}
