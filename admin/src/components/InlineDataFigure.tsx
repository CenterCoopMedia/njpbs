import { useEffect, useMemo, useRef, useState } from "react";
import {
  DATA_FIGURE_PARTS,
  FIGURE_EMBED_SIZES,
  isDataFigureData,
  isTableFigure,
  MAX_FIGURE_HEADING,
  MAX_FIGURE_INTRODUCTION,
  withFigureOption,
  type DataFigureData,
  type DataFigureOptions,
  type FigureEmbedSize,
  type PublicFigureRelease,
} from "../../../packages/content-core/src/data-figure";
import { formatDatasetValue } from "../../../packages/content-core/src/data-figure-render";
import { isPublicFigureRelease, renderDatasetFigure } from "../../../packages/content-core/src/dataset-figures";
import { installTableLookupControls } from "../../../packages/content-core/src/table-lookup-controls";
import type { Principal } from "../../../packages/content-core/src/rbac";
import type { AdminBlock } from "../lib/block-factory";
import { datasetApi, type DatasetApi } from "../lib/datasets";
import { pluginApi, type PluginEmbedOption } from "../lib/plugins";
import { publicSiteOrigin } from "../lib/dev-origins";
import { useOptionalShell } from "../routes/ShellContext";
import { DatasetLibraryDialog } from "./DatasetLibraryDialog";
import { DatasetPickerDialog, type DataFigureDatasetApi } from "./DatasetPickerDialog";
import { PluginEmbedPreview } from "./PluginEmbedPreview";
import { Button, Select, Textarea, TextInput } from "./ui/Primitives";
import "../../../packages/content-core/src/data-figure.css";
import "../../../packages/content-core/src/lookup-search.css";
import "../../../packages/content-core/src/table-lookup.css";
import "../styles/dataset-figures.css";
import { EditorReadOnlyBoundary } from "./EditorReadOnlyBoundary";
import { focusIsLost } from "../lib/focus-lost";

function supportsFigure(api: DatasetApi | null): api is DataFigureDatasetApi {
  return Boolean(api) && typeof (api as Partial<DataFigureDatasetApi>).figure === "function";
}

const PART_LABELS = { number: "Number only", chart: "Chart only", table: "Table only" };
const SIZE_LABELS = { small: "Small", medium: "Medium", large: "Large" };
const SWITCH_LABELS = {
  comparisons: "Comparisons",
  breakdowns: "Categories",
  method: "Method note",
  downloads: "Download line",
};
/** A table always has its search, card and full list. */
const TABLE_SWITCHES: (keyof typeof SWITCH_LABELS)[] = ["method", "downloads"];

/** The figure with another box height for its plugin chart. Medium leaves no field. */
function withEmbedSize(data: DataFigureData, size: FigureEmbedSize): DataFigureData {
  if (!data.embed) return data;
  const { plugin, id } = data.embed;
  return { ...data, embed: { plugin, id, ...(size === "medium" ? {} : { size }) } };
}

/** The optional choices of one placed figure, closed until staff open them. */
function FigureOptions({
  id,
  data,
  label,
  table,
  readOnly,
  onChange,
}: {
  id: string;
  data: DataFigureData;
  label: string;
  table: boolean;
  readOnly: boolean;
  onChange: (data: Record<string, unknown>, discrete?: boolean) => void;
}) {
  const [startsOpen] = useState(Boolean(data.options));
  const options = data.options ?? {};
  const set = <Key extends keyof DataFigureOptions>(
    key: Key,
    value: DataFigureOptions[Key] | "" | undefined,
    discrete = true,
  ) => onChange({ ...withFigureOption(data, key, value) }, discrete);
  return (
    <details className="dataset-figure-more" open={startsOpen || undefined}>
      <summary>More options</summary>
      <EditorReadOnlyBoundary readOnly={readOnly} className="dataset-figure-more__fields">
        {data.embed ? (
          <label className="dataset-figure-more__field" htmlFor={`${id}-figure-size`}>
            <span>Height of the plugin's chart</span>
            <Select
              id={`${id}-figure-size`}
              value={data.embed.size ?? "medium"}
              onChange={(event) =>
                onChange({ ...withEmbedSize(data, event.currentTarget.value as FigureEmbedSize) }, true)
              }
            >
              {FIGURE_EMBED_SIZES.map((size) => (
                <option key={size} value={size}>
                  {SIZE_LABELS[size]}
                </option>
              ))}
            </Select>
          </label>
        ) : null}
        {table ? null : (
          <label className="dataset-figure-more__field" htmlFor={`${id}-figure-only`}>
            <span>Show</span>
            <Select
              id={`${id}-figure-only`}
              value={options.only ?? ""}
              onChange={(event) => set("only", event.currentTarget.value as DataFigureOptions["only"] | "")}
            >
              <option value="">Number, chart and table</option>
              {DATA_FIGURE_PARTS.map((part) => (
                <option key={part} value={part}>
                  {PART_LABELS[part]}
                </option>
              ))}
            </Select>
          </label>
        )}
        <label className="dataset-figure-more__field" htmlFor={`${id}-figure-heading`}>
          <span>Heading</span>
          <TextInput
            id={`${id}-figure-heading`}
            maxLength={MAX_FIGURE_HEADING}
            placeholder={label}
            value={options.heading ?? ""}
            onChange={(event) => set("heading", event.currentTarget.value, false)}
          />
        </label>
        <label className="dataset-figure-more__field" htmlFor={`${id}-figure-introduction`}>
          <span>Introduction</span>
          <Textarea
            id={`${id}-figure-introduction`}
            rows={2}
            maxLength={MAX_FIGURE_INTRODUCTION}
            value={options.introduction ?? ""}
            onChange={(event) => set("introduction", event.currentTarget.value, false)}
          />
        </label>
        <div className="dataset-figure-more__switches" role="group" aria-label="Parts of the figure">
          {(table ? TABLE_SWITCHES : (Object.keys(SWITCH_LABELS) as (keyof typeof SWITCH_LABELS)[])).map((key) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={options[key] !== false}
                onChange={(event) => set(key, event.currentTarget.checked ? undefined : false)}
              />
              <span>{SWITCH_LABELS[key]}</span>
            </label>
          ))}
        </div>
        <p className="field-hint">
          {table
            ? "The search, the full list, the source and the dates always show."
            : "The source and dates always show. The Data Hub draws its own figures and does not use these options for them."}
        </p>
      </EditorReadOnlyBoundary>
    </details>
  );
}

export function InlineDataFigure({
  block,
  onChange,
  readOnly = false,
  generatedHeadingLevel = 2,
  tables = true,
  api: suppliedApi,
  principal: suppliedPrincipal,
  getIdToken: suppliedGetIdToken,
  onResolvedLabel,
}: {
  onResolvedLabel?: (label: string | null) => void;
  block: AdminBlock;
  onChange: (data: Record<string, unknown>, discrete?: boolean) => void;
  readOnly?: boolean;
  generatedHeadingLevel?: number;
  /** False in a step of a scroll story, which has no room for a table with a search. */
  tables?: boolean;
  api?: DataFigureDatasetApi;
  principal?: Principal;
  getIdToken?: () => Promise<string>;
}) {
  const shell = useOptionalShell();
  const principal = suppliedPrincipal ?? shell?.principal;
  const getIdToken = suppliedGetIdToken ?? shell?.getIdToken;
  const connectedApi = useMemo<DatasetApi | null>(
    () => suppliedApi ?? (getIdToken ? datasetApi(getIdToken) : null),
    [getIdToken, suppliedApi],
  );
  const data = isDataFigureData(block.data) ? block.data : null;
  const datasetId = data?.datasetId ?? "";
  const versionMode = data?.version.mode ?? "pinned";
  const releaseId = data?.version.mode === "pinned" ? data.version.releaseId : "";
  const [projection, setProjection] = useState<PublicFigureRelease | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const selectedProjection = useRef<PublicFigureRelease | null>(null);
  const libraryTrigger = useRef<HTMLButtonElement>(null);
  const pinnedVersion = useRef<HTMLInputElement>(null);
  const latestVersion = useRef<HTMLInputElement>(null);
  const [embeds, setEmbeds] = useState<PluginEmbedOption[] | "loading" | "failed">("loading");
  const focusAfterLoad = useRef<"library" | "pinned" | "latest" | "chart" | "retry" | null>(null);
  const surface = useRef<HTMLElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const previewBox = useRef<HTMLDivElement>(null);

  // A failed list leaves the Boardwalk chart as the only choice, and a chosen plugin chart stays chosen.
  useEffect(() => {
    if (!getIdToken) return;
    let current = true;
    pluginApi(getIdToken)
      .embeds()
      .then(
        (list) => current && setEmbeds(list),
        () => current && setEmbeds("failed"),
      );
    return () => {
      current = false;
    };
  }, [getIdToken]);

  useEffect(() => {
    setError("");
    if (!datasetId) {
      setProjection(null);
      setLoading(false);
      return;
    }
    if (!supportsFigure(connectedApi)) {
      setProjection(null);
      setLoading(false);
      setError("Approved dataset values are unavailable in this Admin build.");
      return;
    }
    const selected = selectedProjection.current;
    selectedProjection.current = null;
    if (selected?.datasetId === datasetId && (versionMode === "latestApproved" || selected.releaseId === releaseId)) {
      setProjection(selected);
      setLoading(false);
      return;
    }
    setProjection(null);
    let current = true;
    setLoading(true);
    const version: DataFigureData["version"] =
      versionMode === "latestApproved" ? { mode: "latestApproved" } : { mode: "pinned", releaseId };
    void connectedApi
      .figure({ id: datasetId, version })
      .then((result) => {
        if (!current) return;
        if (
          !isPublicFigureRelease(result) ||
          result.datasetId !== datasetId ||
          (version.mode === "pinned" && result.releaseId !== version.releaseId)
        ) {
          throw new Error("The approved dataset response did not match this figure.");
        }
        setProjection(result);
      })
      .catch((error) => {
        if (current) setError(error instanceof Error ? error.message : "This approved dataset could not be loaded.");
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [connectedApi, datasetId, releaseId, retry, versionMode]);
  useEffect(() => {
    const destination = focusAfterLoad.current;
    if (loading || !destination) return;
    focusAfterLoad.current = null;
    // A retry unmounts its button while loading: return to it if the load failed again,
    // otherwise to the figure.
    const target =
      destination === "library"
        ? libraryTrigger.current
        : destination === "pinned"
          ? pinnedVersion.current
          : destination === "retry"
            ? (retryButton.current ?? surface.current)
            : destination === "chart"
              ? document.getElementById(`${block.id}-figure-chart`)
              : latestVersion.current;
    if (target?.isConnected && focusIsLost()) target.focus();
  }, [loading, block.id]);

  const matchingProjection =
    projection &&
    projection.datasetId === datasetId &&
    (versionMode === "latestApproved" || projection.releaseId === releaseId)
      ? projection
      : null;
  const table = isTableFigure(matchingProjection) ? matchingProjection : null;
  const measure = matchingProjection && !isTableFigure(matchingProjection) ? matchingProjection : null;
  const shown = table ?? measure?.release;
  const resolvedLabel = shown && !loading && !error ? shown.label : null;
  useEffect(() => {
    onResolvedLabel?.(resolvedLabel);
    return () => onResolvedLabel?.(null);
  }, [onResolvedLabel, resolvedLabel]);

  function select(next: PublicFigureRelease) {
    // A new figure follows the latest approved release. A figure that has a dataset keeps its choice.
    const version: DataFigureData["version"] =
      datasetId && versionMode === "pinned"
        ? { mode: "pinned", releaseId: next.releaseId }
        : { mode: "latestApproved" };
    const reloads =
      datasetId !== next.datasetId ||
      versionMode !== version.mode ||
      (version.mode === "pinned" && releaseId !== version.releaseId);
    selectedProjection.current = reloads ? next : null;
    setProjection(next);
    setError("");
    onChange(
      {
        datasetId: next.datasetId,
        version,
        display: data?.display ?? "expanded",
        ...(data?.options ? { options: data.options } : {}),
        ...(data?.embed && next.datasetId === datasetId ? { embed: data.embed } : {}),
      },
      true,
    );
  }

  async function selectFromLibrary(id: string) {
    setLibraryOpen(false);
    if (!supportsFigure(connectedApi)) {
      setError("Approved dataset values are unavailable in this Admin build.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const next = await connectedApi.figure({ id, version: { mode: "latestApproved" } });
      if (!isPublicFigureRelease(next) || next.datasetId !== id)
        throw new Error("The approved dataset response did not match this selection.");
      select(next);
    } catch (error) {
      setError(error instanceof Error ? error.message : "This approved dataset could not be loaded.");
    } finally {
      setLoading(false);
    }
  }

  // The search works in the preview, so staff can check a town before readers do.
  useEffect(() => {
    if (previewBox.current) installTableLookupControls(previewBox.current, { address: false });
  });

  if (!data)
    return (
      <section className="inline-block-surface inline-data-figure">
        <div className="dataset-figure-message dataset-figure-message--error" role="alert">
          <p>This Data figure has invalid settings. Remove it and add a new Data figure.</p>
        </div>
      </section>
    );

  // The plugin's chart has its own preview below: the public address shows nothing before the data is public.
  const preview =
    matchingProjection && isDataFigureData(data, true)
      ? renderDatasetFigure(block.id, data, matchingProjection, generatedHeadingLevel, publicSiteOrigin).replace(
          /<iframe[^>]*><\/iframe>/,
          "<p><strong>The plugin's chart shows here.</strong></p>",
        )
      : "";
  const choices = Array.isArray(embeds)
    ? embeds.filter((embed) => !embed.problem && embed.datasetId === datasetId)
    : [];
  const embedKey = (embed: { plugin: string; id: string } | undefined) => (embed ? `${embed.plugin}/${embed.id}` : "");
  const chosenKey = embedKey(data.embed);
  const chosen = choices.find((embed) => embedKey(embed) === chosenKey);
  // The chart choice sits above the other choices, so they wait for it: its late arrival would move them.
  const chartsKnown = !getIdToken || embeds !== "loading";
  const chartShows = !data.options?.only || data.options.only === "chart";
  const chooseChart = (key: string) => {
    const rest = { ...data };
    delete rest.embed;
    const next = choices.find((embed) => embedKey(embed) === key);
    if (next && data.version.mode === "pinned") focusAfterLoad.current = "chart";
    onChange(
      next ? { ...rest, version: { mode: "latestApproved" }, embed: { plugin: next.plugin, id: next.id } } : rest,
      true,
    );
  };
  const ready = projection && shown && !loading && !error;
  return (
    <section ref={surface} tabIndex={-1} className="inline-block-surface inline-data-figure" aria-label="Data figure">
      {!datasetId ? (
        <div className="dataset-figure-empty">
          <p>
            <strong>Choose a dataset</strong>
          </p>
          <p>The dataset owns the value, chart text, source values and method.</p>
        </div>
      ) : null}
      {/* Above the values: their late arrival then moves no button. */}
      <div className="dataset-figure-actions button-row">
        <Button disabled={readOnly || loading || !supportsFigure(connectedApi)} onClick={() => setPickerOpen(true)}>
          {datasetId ? "Change dataset" : "Choose dataset"}
        </Button>
        <Button
          ref={libraryTrigger}
          disabled={readOnly || loading || !supportsFigure(connectedApi) || !principal}
          onClick={() => setLibraryOpen(true)}
        >
          {datasetId ? "Edit dataset" : "Create or edit datasets"}
        </Button>
      </div>
      {loading ? <p role="status">Loading approved dataset values…</p> : null}
      {error ? (
        <div className="dataset-figure-message dataset-figure-message--error" role="alert">
          <p>{error}</p>
          <div className="button-row">
            <Button
              ref={retryButton}
              data-readonly-allowed
              disabled={loading}
              onClick={() => {
                focusAfterLoad.current = "retry";
                setRetry((value) => value + 1);
              }}
            >
              Try again
            </Button>
            {!readOnly && supportsFigure(connectedApi) ? (
              <Button onClick={() => setPickerOpen(true)}>Choose another dataset</Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {ready ? (
        <div className="dataset-figure-summary">
          <div>
            <p>
              <strong>{shown.label}</strong>
            </p>
            <p className="dataset-figure-summary__value">
              {measure
                ? formatDatasetValue(measure.release.value, measure.release.unit)
                : `Table with ${table!.rows.length.toLocaleString("en-US")} rows`}
            </p>
          </div>
          <dl>
            <div>
              <dt>Period</dt>
              <dd>{shown.period.label}</dd>
            </div>
            <div>
              <dt>Source</dt>
              <dd>{shown.source.publisher}</dd>
            </div>
            <div>
              <dt>Approval</dt>
              <dd>Revision {projection.revision}</dd>
            </div>
          </dl>
        </div>
      ) : null}
      {ready && !chartsKnown ? <p role="status">Loading the figure's choices…</p> : null}
      {ready && chartsKnown ? (
        <>
          {choices.length || data.embed ? (
            <EditorReadOnlyBoundary readOnly={readOnly} className="dataset-figure-chart">
              <label className="dataset-figure-more__field" htmlFor={`${block.id}-figure-chart`}>
                <span>Chart</span>
                <Select
                  id={`${block.id}-figure-chart`}
                  value={chosenKey}
                  onChange={(event) => chooseChart(event.currentTarget.value)}
                >
                  <option value="">Boardwalk chart</option>
                  {choices.map((embed) => (
                    <option key={embedKey(embed)} value={embedKey(embed)}>
                      {embed.title} ({embed.pluginName})
                    </option>
                  ))}
                  {data.embed && !chosen ? <option value={chosenKey}>Plugin chart</option> : null}
                </Select>
              </label>
            </EditorReadOnlyBoundary>
          ) : null}
          {measure && data.embed && chosen && chartShows ? (
            <PluginEmbedPreview
              embed={chosen}
              projection={measure}
              size={data.embed.size}
              onSize={readOnly ? undefined : (size) => onChange({ ...withEmbedSize(data, size) }, true)}
            />
          ) : null}
          {data.embed && !chosen ? (
            <p className="field-hint" role="status">
              {embeds === "failed"
                ? "The preview of the plugin's chart could not be loaded. The figure keeps its chart."
                : "This plugin chart is not available now. Readers see Boardwalk's chart in its place."}
            </p>
          ) : null}
          <div className="dataset-figure-options">
            <EditorReadOnlyBoundary readOnly={readOnly}>
              <legend>Version</legend>
              <label>
                <input
                  ref={pinnedVersion}
                  type="radio"
                  name={`data-figure-version-${block.id}`}
                  disabled={Boolean(data.embed)}
                  checked={data.version.mode === "pinned"}
                  onChange={() => {
                    focusAfterLoad.current = "pinned";
                    onChange({ ...data, version: { mode: "pinned", releaseId: projection.releaseId } }, true);
                  }}
                />
                <span>Keep this reporting release</span>
              </label>
              <label>
                <input
                  ref={latestVersion}
                  type="radio"
                  name={`data-figure-version-${block.id}`}
                  checked={data.version.mode === "latestApproved"}
                  onChange={() => {
                    focusAfterLoad.current = "latest";
                    onChange({ ...data, version: { mode: "latestApproved" } }, true);
                  }}
                />
                <span>Use the latest approved release</span>
              </label>
              {data.embed ? (
                <p className="field-hint">A plugin's chart always shows the latest approved release.</p>
              ) : null}
            </EditorReadOnlyBoundary>
            {/* A table has one display. */}
            {table ? null : (
              <EditorReadOnlyBoundary readOnly={readOnly}>
                <legend>Display</legend>
                <label>
                  <input
                    type="radio"
                    name={`data-figure-display-${block.id}`}
                    disabled={Boolean(data.options?.only)}
                    checked={data.display === "compact"}
                    onChange={() => onChange({ ...data, display: "compact" }, true)}
                  />
                  <span>Compact</span>
                </label>
                <label>
                  <input
                    type="radio"
                    name={`data-figure-display-${block.id}`}
                    disabled={Boolean(data.options?.only)}
                    checked={data.display === "expanded"}
                    onChange={() => onChange({ ...data, display: "expanded" }, true)}
                  />
                  <span>Expanded</span>
                </label>
                {data.options?.only ? (
                  <p className="field-hint">This choice applies when the figure shows all its parts.</p>
                ) : null}
              </EditorReadOnlyBoundary>
            )}
          </div>
          <FigureOptions
            // A figure with options opens them, so a hidden part has a visible cause.
            key={block.id}
            id={block.id}
            data={data}
            label={shown.label}
            table={Boolean(table)}
            readOnly={readOnly}
            onChange={onChange}
          />
          <p className="dataset-figure-shared-note">
            Shared values change in the dataset. This block keeps only the dataset and the choices above.
          </p>
          <div
            // A Post keeps its blocks in a form, and a browser drops a form that it reads inside another one. A new
            // element is filled before it joins the page, so the search of a table keeps its own form.
            key={preview}
            ref={previewBox}
            className="dataset-figure-preview"
            data-readonly-allowed
            role="group"
            aria-label="Data figure preview"
            dangerouslySetInnerHTML={{ __html: preview }}
          />
        </>
      ) : null}
      {supportsFigure(connectedApi) ? (
        <DatasetPickerDialog
          api={connectedApi}
          tables={tables}
          open={pickerOpen}
          selectedId={datasetId || undefined}
          onClose={() => setPickerOpen(false)}
          onChoose={select}
        />
      ) : null}
      {libraryOpen && supportsFigure(connectedApi) && principal ? (
        <DatasetLibraryDialog
          api={connectedApi}
          tables={tables}
          principal={principal}
          selectedId={datasetId || undefined}
          onClose={() => {
            focusAfterLoad.current = "library";
            setLibraryOpen(false);
            setRetry((value) => value + 1);
          }}
          onSelect={(id) => void selectFromLibrary(id)}
        />
      ) : null}
    </section>
  );
}
