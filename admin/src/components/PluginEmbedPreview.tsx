import { useEffect, useRef, useState } from "react";
import {
  FIGURE_EMBED_SIZES,
  type DatasetPublicProjection,
  type FigureEmbedSize,
} from "../../../packages/content-core/src/data-figure";
import { embedPreviewDocument } from "../lib/plugin-embed-page";
import type { PluginEmbedOption } from "../lib/plugins";
import { Button } from "./ui/Primitives";
import "../styles/plugin-embed-preview.css";

/** The box of a figure on a 390 pixel phone and on a computer, in pixels. The heights are those of data-figure.css. */
export const EMBED_VIEWS = {
  phone: { label: "Phone", width: 358, heights: { small: 256, medium: 416, large: 640 } },
  computer: { label: "Computer", width: 720, heights: { small: 224, medium: 352, large: 544 } },
} as const;
type EmbedView = keyof typeof EMBED_VIEWS;
const VIEWS = Object.keys(EMBED_VIEWS) as EmbedView[];
interface Overflow {
  tall: boolean;
  wide: boolean;
}

type Page = { state: "loading" } | { state: "failed"; message: string } | { state: "ready"; html: string | null };

function EmbedFrame({
  view,
  size,
  title,
  html,
  shown,
  scale,
  onMeasure,
}: {
  view: EmbedView;
  size: FigureEmbedSize;
  title: string;
  html: string;
  shown: boolean;
  scale: number;
  onMeasure: (view: EmbedView, overflow: Overflow) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const { width, heights } = EMBED_VIEWS[view];
  const measure = () => {
    const root = frame.current?.contentDocument?.documentElement;
    if (root)
      onMeasure(view, {
        tall: root.scrollHeight > root.clientHeight + 1,
        wide: root.scrollWidth > root.clientWidth + 1,
      });
  };
  // A new size keeps the loaded document, so the frame sends no load event.
  useEffect(measure, [size]);
  return (
    <iframe
      ref={frame}
      className="plugin-embed-preview__frame"
      title={`${title}, ${EMBED_VIEWS[view].label.toLowerCase()} preview`}
      // No scripts, forms or new windows. The same origin only lets Boardwalk measure the content.
      sandbox="allow-same-origin"
      referrerPolicy="no-referrer"
      srcDoc={html}
      hidden={!shown}
      style={{ width, height: heights[size], transform: `scale(${scale})` }}
      onLoad={measure}
    />
  );
}

/** A plugin's chart with approved values, at the size of its box on a phone and on a computer. */
export function PluginEmbedPreview({
  embed,
  projection,
  size = "medium",
  onSize,
}: {
  embed: PluginEmbedOption;
  projection: DatasetPublicProjection;
  size?: FigureEmbedSize;
  /** Changes the box of a placed figure. Without it, the preview only advises. */
  onSize?: (size: FigureEmbedSize) => void;
}) {
  const [page, setPage] = useState<Page>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<EmbedView>("phone");
  const [overflow, setOverflow] = useState<Partial<Record<EmbedView, Overflow>>>({});
  const [room, setRoom] = useState<number>(EMBED_VIEWS.phone.width);
  const stage = useRef<HTMLDivElement>(null);
  // A list read again gives an equal entry, which keeps the loaded page.
  const source = JSON.stringify(embed);

  useEffect(() => {
    let current = true;
    setPage({ state: "loading" });
    setOverflow({});
    embedPreviewDocument(JSON.parse(source) as PluginEmbedOption, projection).then(
      (html) => current && setPage({ state: "ready", html }),
      (error) =>
        current &&
        setPage({
          state: "failed",
          message: error instanceof Error ? error.message : "The plugin's chart could not be loaded. Try again.",
        }),
    );
    return () => {
      current = false;
    };
  }, [source, projection, attempt]);
  useEffect(() => {
    const element = stage.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setRoom(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const scaleOf = (name: EmbedView) => Math.min(1, room / EMBED_VIEWS[name].width);
  const next = FIGURE_EMBED_SIZES[FIGURE_EMBED_SIZES.indexOf(size) + 1];
  const where = (key: keyof Overflow) =>
    VIEWS.filter((name) => overflow[name]?.[key])
      .map((name, index) => `${index ? "on" : "On"} a ${EMBED_VIEWS[name].label.toLowerCase()}`)
      .join(" and ");
  const tall = where("tall");
  const wide = where("wide");
  return (
    <div className="plugin-embed-preview">
      <div className="button-row" role="group" aria-label="Preview size">
        {VIEWS.map((name) => (
          <Button
            key={name}
            variant="ghost"
            data-readonly-allowed
            aria-pressed={view === name}
            onClick={() => setView(name)}
          >
            {EMBED_VIEWS[name].label}
          </Button>
        ))}
      </div>
      <div
        ref={stage}
        className="plugin-embed-preview__stage"
        style={{ height: EMBED_VIEWS[view].heights[size] * scaleOf(view) }}
      >
        {page.state === "ready" && page.html !== null ? (
          VIEWS.map((name) => (
            <EmbedFrame
              key={name}
              view={name}
              size={size}
              title={embed.title}
              html={page.html!}
              shown={view === name}
              scale={scaleOf(name)}
              onMeasure={(measured, result) => setOverflow((before) => ({ ...before, [measured]: result }))}
            />
          ))
        ) : page.state === "loading" ? (
          <p role="status">Loading the plugin's chart…</p>
        ) : page.state === "failed" ? (
          <div role="alert">
            <p>{page.message}</p>
            <Button data-readonly-allowed onClick={() => setAttempt((value) => value + 1)}>
              Try again
            </Button>
          </div>
        ) : (
          <p>The plugin's chart cannot show the current release. Readers see Boardwalk's chart in its place.</p>
        )}
      </div>
      <div className="plugin-embed-preview__advice" role="status">
        {tall ? (
          <p>
            {tall}, the chart is higher than its box, so readers must scroll inside it.
            {next
              ? onSize
                ? ""
                : " Choose a larger size after you place it."
              : " This is the largest size. Ask the plugin's owner for a shorter chart."}
          </p>
        ) : null}
        {wide ? <p>{wide}, the chart is wider than its box. Ask the plugin's owner to make it fit.</p> : null}
      </div>
      {tall && next && onSize ? (
        <div className="button-row">
          <Button onClick={() => onSize(next)}>Use the {next} size</Button>
        </div>
      ) : null}
    </div>
  );
}
