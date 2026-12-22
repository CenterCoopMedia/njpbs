import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from "react";
import type { MediaAssetSummary, MediaFocalPoint } from "../../lib/functions";
import { useHistoryLayer } from "../../lib/history-layers";
import { mediaLabels } from "../../lib/media-labels";
import { useMediaQuery } from "../ui/floating";
import { LinkedCommentContext } from "../../lib/linked-comment";
import { Sheet, type SheetSnap } from "../ui/Sheet";
import { ControlSizingProvider } from "../../context/ControlSizingContext";
import { Button, InlineMessage } from "../ui/Primitives";
import { LoadingIndicator } from "../ui/LoadingIndicator";
import { Icon } from "../ui/Icon";

/** The photo's library focal point draft (#1490): set here, saved with Details. */
export interface ImageFocalDraft {
  /** Null is center, as for an image without a point. */
  value: MediaFocalPoint | null;
  onChange: (value: MediaFocalPoint | null) => void;
  /** True while Details saves: the point is shown but holds still. */
  disabled?: boolean;
}

const FOCAL_STEP = 0.01;
const clampFraction = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
const focalWords = (point: MediaFocalPoint | null) =>
  point ? `${Math.round(point.x * 100)}% across, ${Math.round(point.y * 100)}% down` : "Center";

function ImageViewingPane({
  asset,
  comparison = false,
  labeled,
  detailsOpen,
  focal,
}: {
  asset: MediaAssetSummary;
  comparison?: boolean;
  labeled?: boolean;
  detailsOpen: boolean;
  focal?: ImageFocalDraft;
}) {
  const focalHintId = useId();
  const imageRef = useRef<HTMLImageElement>(null);
  // Placing is a mode of the stage: a click or tap on the photo, or the arrow keys, set the point.
  const [placing, setPlacing] = useState(false);
  const placingActive = placing && !!focal;
  const point = focal?.value ?? null;
  const setPoint = (next: MediaFocalPoint | null) => {
    if (focal && !focal.disabled) focal.onChange(next);
  };
  const moveFocal = (dx: number, dy: number) => {
    const from = point ?? { x: 0.5, y: 0.5 };
    setPoint({ x: clampFraction(from.x + dx), y: clampFraction(from.y + dy) });
  };
  const stage = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [size, setSize] = useState({ width: asset.width ?? 1, height: asset.height ?? 1 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const pan = useRef({ left: 0, top: 0 });
  const fit = Math.min(1, viewport.width / size.width, viewport.height / size.height);
  const scale = zoom === "fit" ? Math.max(0.01, fit) : zoom;
  const percent = Math.round(scale * 100);
  const fileLabel = asset.originalAvailable ? "Web copy" : "Original image";

  useEffect(() => {
    const element = stage.current;
    if (!element || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(([entry]) => {
      // A hidden phone stage has no size; keep its last real viewing bounds.
      if (entry.contentRect.width && entry.contentRect.height)
        setViewport({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = stage.current;
    if (element) {
      element.scrollLeft = pan.current.left;
      element.scrollTop = pan.current.top;
    }
  }, [detailsOpen]);

  function changeZoom(value: number | "fit") {
    if (value === "fit") {
      pan.current = { left: 0, top: 0 };
      if (stage.current) {
        stage.current.scrollLeft = 0;
        stage.current.scrollTop = 0;
      }
    }
    setZoom(value);
  }
  return (
    <section className="image-viewer-pane" aria-label={comparison ? "Comparison image" : "Current image"}>
      <ControlSizingProvider size="compact">
        <div
          className="image-viewer-toolbar"
          data-placing={placingActive || undefined}
          role="group"
          aria-label={comparison ? "Comparison image view controls" : "Image view controls"}
          onKeyDown={(event) => {
            if (event.key.startsWith("Arrow")) event.stopPropagation();
          }}
        >
          {labeled ? (
            <p className="image-viewer-identity">
              {asset.name} · {asset.id} · v{asset.version}
            </p>
          ) : null}
          <Button variant="ghost" aria-pressed={zoom === "fit"} onClick={() => changeZoom("fit")}>
            Fit
          </Button>
          <Button variant="ghost" aria-label="View at 100%" aria-pressed={zoom === 1} onClick={() => changeZoom(1)}>
            100%
          </Button>
          <Button
            variant="ghost"
            aria-label="Zoom out"
            title="Zoom out"
            disabled={status !== "ready" || scale <= 0.25}
            onClick={() => changeZoom(Math.max(0.25, scale - 0.25))}
          >
            −
          </Button>
          <output aria-label="Image zoom" aria-live={zoom === "fit" ? "off" : "polite"}>
            {status === "ready" ? `${percent}%` : "--"}
          </output>
          <Button
            variant="ghost"
            aria-label="Zoom in"
            title="Zoom in"
            disabled={status !== "ready" || scale >= 3}
            onClick={() => changeZoom(Math.min(3, scale + 0.25))}
          >
            <Icon name="plus" />
          </Button>
          <span className="image-viewer-preview-size">
            {size.width} × {size.height} preview
          </span>
          {focal ? (
            <Button
              variant="ghost"
              aria-pressed={placingActive}
              disabled={status !== "ready"}
              onClick={() => setPlacing((value) => !value)}
            >
              Set focal point
            </Button>
          ) : null}
          {placingActive ? (
            <div className="image-viewer-focal-bar" role="group" aria-label="Focal point">
              <output aria-live="polite">Focal point: {focalWords(point)}</output>
              <Button variant="ghost" disabled={!point || focal?.disabled} onClick={() => setPoint(null)}>
                Use center
              </Button>
              <p id={focalHintId}>
                Click or tap the photo, or use the arrow keys, then save Details. New crops start here; posts already
                made keep their crop.
              </p>
            </div>
          ) : null}
        </div>
      </ControlSizingProvider>
      <div
        className="image-viewer-stage"
        data-status={status}
        ref={stage}
        role="region"
        aria-label={comparison ? "Comparison image viewing surface" : "Image viewing surface"}
        tabIndex={0}
        data-placing={placingActive || undefined}
        aria-describedby={placingActive ? focalHintId : undefined}
        onKeyDown={(event) => {
          if (!event.key.startsWith("Arrow")) return;
          event.stopPropagation();
          if (!placingActive) return;
          event.preventDefault();
          const step = event.shiftKey ? FOCAL_STEP * 10 : FOCAL_STEP;
          if (event.key === "ArrowLeft") moveFocal(-step, 0);
          else if (event.key === "ArrowRight") moveFocal(step, 0);
          else if (event.key === "ArrowUp") moveFocal(0, -step);
          else if (event.key === "ArrowDown") moveFocal(0, step);
        }}
        onScroll={(event) => {
          if (event.currentTarget.getClientRects().length)
            pan.current = { left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop };
        }}
      >
        {status === "loading" ? <LoadingIndicator label={`Loading ${fileLabel.toLowerCase()}`} layout="stack" /> : null}
        {status === "error" ? (
          <InlineMessage tone="error" title={`${fileLabel} could not be loaded`}>
            <a href={asset.url} rel="noreferrer" target="_blank">
              {asset.originalAvailable ? "Open web copy" : "Open original"}
            </a>{" "}
            to try again.
          </InlineMessage>
        ) : null}
        <div
          className="image-viewer-canvas"
          style={{ width: size.width * scale, height: size.height * scale }}
          onClick={(event) => {
            const rect = imageRef.current?.getBoundingClientRect();
            if (!placingActive || !rect?.width || !rect.height) return;
            setPoint({
              x: clampFraction((event.clientX - rect.left) / rect.width),
              y: clampFraction((event.clientY - rect.top) / rect.height),
            });
          }}
        >
          {placingActive ? (
            <span
              className="image-viewer-focal-marker"
              aria-hidden="true"
              style={{ left: `${(point?.x ?? 0.5) * 100}%`, top: `${(point?.y ?? 0.5) * 100}%` }}
            />
          ) : null}
          <img
            ref={imageRef}
            alt={asset.altText ?? ""}
            decoding="async"
            draggable={false}
            src={asset.url}
            onError={() => setStatus("error")}
            onLoad={(event) => {
              const image = event.currentTarget;
              if (image.naturalWidth && image.naturalHeight)
                setSize({ width: image.naturalWidth, height: image.naturalHeight });
              setStatus("ready");
            }}
          />
        </div>
      </div>
    </section>
  );
}

/** Viewing state and the metadata draft stay mounted during comparison and Details changes. */
export function ImageViewingSurface({
  asset,
  inspector,
  comparisonAssets = [],
  sheetEscape,
  focal,
}: {
  asset: MediaAssetSummary;
  inspector: ReactNode;
  /** Present when this person can edit the photo's details. */
  focal?: ImageFocalDraft;
  comparisonAssets?: readonly MediaAssetSummary[];
  /** The viewer frame calls this on Escape; it closes the Details sheet if one is open. */
  sheetEscape?: MutableRefObject<(() => boolean) | null>;
}) {
  const detailsId = useId();
  const narrowViewer = useMediaQuery("(max-width: 780px)");
  const detailsButton = useRef<HTMLButtonElement>(null);
  const closeDetailsButton = useRef<HTMLButtonElement>(null);
  const returnToDetails = useRef(false);
  const invalidField = useRef<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null>(null);
  // A link to one comment opens Details at every width, because the comment is there.
  const linkedComment = useContext(LinkedCommentContext);
  const [detailsOpen, setDetailsOpen] = useState(() => window.innerWidth > 780 || linkedComment !== null);
  const [comparisonId, setComparisonId] = useState("");
  // Narrow widths (#1490): Details opens as a sheet over the photo instead of replacing it, and
  // Back or Escape closes the sheet first. The inspector stays in one tree at every width, so an
  // unsaved draft survives a resize.
  const sheetActive = narrowViewer;
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>("half");
  useHistoryLayer("photo-details", sheetActive && detailsOpen, () => (setDetailsOpen(false), true));
  // Crossing the breakpoint keeps focus where it is. Narrowing opens the sheet only if focus is in
  // Details, so the sheet never covers or takes focus from the photo; widening brings back the
  // desktop Details state from before.
  const desktopDetailsOpen = useRef(detailsOpen);
  const detailsOpenNow = useRef(detailsOpen);
  detailsOpenNow.current = detailsOpen;
  const firstLayout = useRef(true);
  useLayoutEffect(() => {
    if (firstLayout.current) {
      firstLayout.current = false;
      return;
    }
    if (sheetActive) {
      desktopDetailsOpen.current = detailsOpenNow.current;
      const active = document.activeElement;
      const focusInDetails = Boolean(active && document.getElementById(detailsId)?.contains(active));
      if (!focusInDetails) setDetailsOpen(false);
    } else if (desktopDetailsOpen.current) setDetailsOpen(true);
  }, [sheetActive, detailsId]);
  // The photo fits the space the open sheet leaves above it. It is measured, because the header
  // and the browser chrome differ by device.
  const workspaceRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    if (!sheetActive || !detailsOpen) {
      workspace.style.removeProperty("--image-sheet-overlap");
      return;
    }
    const sheet = workspace.querySelector<HTMLElement>(".ui-sheet");
    const panes = workspace.querySelector<HTMLElement>(".image-viewer-panes");
    if (!sheet || !panes) return;
    const measure = () => {
      // The sheet's resting top, not its live rect: it slides in with a transform.
      const bottom = parseFloat(getComputedStyle(sheet).bottom) || 0;
      const restingTop = window.innerHeight - bottom - sheet.offsetHeight;
      const overlap = panes.getBoundingClientRect().bottom - restingTop;
      workspace.style.setProperty("--image-sheet-overlap", `${Math.max(0, Math.round(overlap))}px`);
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(sheet);
    observer?.observe(panes);
    window.addEventListener("resize", measure);
    sheet.addEventListener("transitionend", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      sheet.removeEventListener("transitionend", measure);
    };
  }, [sheetActive, detailsOpen, sheetSnap]);
  // Escape closes the sheet only; the viewer under it stays open. A control that uses Escape first
  // (a tag list, a popover, a hint) keeps it. Inside the workspace its key handler closes the sheet;
  // elsewhere in the viewer, such as its header, the viewer frame asks through sheetEscape first.
  useEffect(() => {
    if (!sheetEscape) return;
    sheetEscape.current = () => {
      if (!sheetActive || !detailsOpen) return false;
      setDetailsOpen(false);
      return true;
    };
    return () => {
      sheetEscape.current = null;
    };
  });
  const choices = comparisonAssets.filter(
    (item) => item.id !== asset.id && item.kind === "image" && item.lifecycle === "active",
  );
  const comparison = choices.find((item) => item.id === comparisonId);

  useLayoutEffect(() => {
    if (detailsOpen && invalidField.current) {
      const field = invalidField.current;
      invalidField.current = null;
      field.reportValidity();
    }
    if (!detailsOpen && returnToDetails.current) {
      returnToDetails.current = false;
      detailsButton.current?.focus();
    }
  }, [detailsOpen]);

  return (
    <div
      ref={workspaceRef}
      className="image-viewer-workspace"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        if (!sheetActive || !detailsOpen) return;
        event.preventDefault();
        event.stopPropagation();
        setDetailsOpen(false);
      }}
      data-details-open={sheetActive ? false : detailsOpen}
      data-sheets={sheetActive || undefined}
      data-sheet-snap={sheetActive && detailsOpen ? sheetSnap : undefined}
    >
      <div
        className="image-viewer-workspace-controls"
        role="group"
        aria-label="Image workspace controls"
        onKeyDown={(event) => {
          if (event.key.startsWith("Arrow")) event.stopPropagation();
        }}
      >
        {choices.length ? (
          <label className="image-viewer-compare-control">
            <span className="image-viewer-compare-label">Compare with</span>
            <select value={comparison?.id ?? ""} onChange={(event) => setComparisonId(event.target.value)}>
              <option value="">None</option>
              {choices.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {item.id} · v{item.version}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <Button
          ref={detailsButton}
          className="image-viewer-details-toggle"
          variant="ghost"
          aria-controls={detailsId}
          aria-expanded={detailsOpen}
          aria-pressed={detailsOpen}
          onClick={() => setDetailsOpen((value) => !value)}
        >
          Details
        </Button>
      </div>
      <div className="image-viewer-panes" data-comparing={Boolean(comparison)}>
        <ImageViewingPane
          key={asset.url}
          asset={asset}
          labeled={Boolean(comparison)}
          detailsOpen={detailsOpen}
          focal={focal}
        />
        {comparison ? (
          <ImageViewingPane
            key={`${comparison.id}:${comparison.version}:${comparison.url}`}
            asset={comparison}
            comparison
            labeled
            detailsOpen={detailsOpen}
          />
        ) : null}
      </div>
      <p className="image-viewer-preview-note">
        Viewing controls keep the file unchanged. 100% shows the preview at its pixel size.
      </p>
      <Sheet
        inline={!sheetActive}
        open={detailsOpen}
        title={mediaLabels.photoDetails}
        snap={sheetSnap}
        onSnapChange={setSheetSnap}
        onClose={() => setDetailsOpen(false)}
      >
        <aside
          className="image-viewer-details"
          id={detailsId}
          hidden={!sheetActive && !detailsOpen}
          role="none"
          onSubmitCapture={() => setDetailsOpen(true)}
          onInvalidCapture={(event) => {
            if (detailsOpen) return;
            event.preventDefault();
            const field = event.target;
            if (
              !invalidField.current &&
              (field instanceof HTMLInputElement ||
                field instanceof HTMLTextAreaElement ||
                field instanceof HTMLSelectElement)
            )
              invalidField.current = field;
            setDetailsOpen(true);
          }}
        >
          {sheetActive ? null : (
            <div className="image-viewer-details-heading">
              <h3>{mediaLabels.photoDetails}</h3>
              <Button
                ref={closeDetailsButton}
                variant="ghost"
                aria-label="Close image details"
                title="Close image details"
                onClick={() => {
                  returnToDetails.current = true;
                  setDetailsOpen(false);
                }}
              >
                <Icon name="close" />
              </Button>
            </div>
          )}
          {inspector}
        </aside>
      </Sheet>
    </div>
  );
}
