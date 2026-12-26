import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  isTableFigure,
  type DataFigureVersion,
  type DatasetPublicProjection,
  type PublicFigureRelease,
} from "../../../packages/content-core/src/data-figure";
import {
  formatDatasetCoverage,
  formatDatasetDate,
  formatDatasetValue,
} from "../../../packages/content-core/src/data-figure-render";
import { isPublicFigureRelease } from "../../../packages/content-core/src/dataset-figures";
import {
  isTableRelease,
  validateAnyDatasetRelease,
  type AnyDatasetRelease,
  type DatasetTableRelease,
} from "../../../packages/content-core/src/datasets";
import { datasetChanges, measured } from "../lib/dataset-changes";
import type { DatasetApi, DatasetSummary } from "../lib/datasets";
import { Button, StatusBadge, TextInput } from "./ui/Primitives";
import { focusIsLost } from "../lib/focus-lost";

export interface DataFigureDatasetApi extends DatasetApi {
  figure(input: { id: string; version: DataFigureVersion }): Promise<PublicFigureRelease>;
}

/** The values under review: an approved release, or a draft that the choice will approve. */
type Candidate =
  | {
      release: DatasetPublicProjection["release"] | Extract<PublicFigureRelease, { kind: "table" }>;
      projection: PublicFigureRelease;
      draft?: never;
    }
  | {
      release: AnyDatasetRelease;
      /** One request id for each review of a draft, so a retry cannot approve twice. */
      draft: { id: string; baseVersion: number; requestId: string };
      projection?: never;
    };

function availability(record: DatasetSummary, tables: boolean): { available: boolean; label: string } {
  if (record.archived) return { available: false, label: "Archived. This dataset cannot be selected." };
  if (record.kind === "table" && !tables)
    return { available: false, label: "Table. A step of a story shows one measure." };
  if (!record.approvedReleaseId) {
    return record.canApprove
      ? { available: true, label: "Draft. Your choice approves this version." }
      : { available: false, label: "Draft. Its owner or a publisher can approve it." };
  }
  if (record.state === "approved") return { available: true, label: "Approved" };
  return { available: true, label: `Approved release available. A ${record.state} update is in progress.` };
}

/** What the choice of a draft approves. The button after it takes the focus, so a long list scrolls in its own box. */
function DraftTableRows({ release }: { release: DatasetTableRelease }) {
  return (
    <div className="dataset-picker-table-values">
      <table>
        <caption>Table values</caption>
        <thead>
          <tr>
            <th scope="col">{release.rowLabel}</th>
            {release.groupLabel ? <th scope="col">{release.groupLabel}</th> : null}
            {release.columns.map((column) => (
              <th key={column.key} scope="col">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {release.rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">{row.name}</th>
              {release.groupLabel ? <td>{row.group}</td> : null}
              {release.columns.map((column, index) => (
                <td key={column.key}>{measured(row.values[index], column.unit) || "Missing"}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DraftValues({ release }: { release: AnyDatasetRelease }) {
  const heading = useId();
  return (
    <>
      <h4 id={heading}>Everything that readers can see</h4>
      <div className="dataset-release-scroll" role="region" aria-labelledby={heading} tabIndex={0}>
        <dl>
          {datasetChanges(null, release).map(({ field, after }) => (
            <div key={field}>
              <dt>{field}</dt>
              <dd>{after}</dd>
            </div>
          ))}
        </dl>
        {isTableRelease(release) ? <DraftTableRows release={release} /> : null}
      </div>
    </>
  );
}

export function DatasetPickerDialog({
  api,
  open,
  selectedId,
  tables = false,
  onClose,
  onChoose,
}: {
  api: DataFigureDatasetApi;
  open: boolean;
  selectedId?: string;
  /** Whether the figure can show a table with a search. */
  tables?: boolean;
  onClose: () => void;
  onChoose: (projection: PublicFigureRelease) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const request = useRef(0);
  const candidateRequest = useRef(0);
  const candidateChoice = useRef<HTMLButtonElement>(null);
  const errorBox = useRef<HTMLDivElement>(null);
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [records, setRecords] = useState<DatasetSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [candidateBusy, setCandidateBusy] = useState(false);

  const load = useCallback(
    async (nextCursor?: string) => {
      const sequence = ++request.current;
      setBusy(true);
      setError("");
      try {
        const result = await api.list(nextCursor);
        if (sequence !== request.current) return;
        setRecords((current) => (nextCursor ? [...current, ...result.datasets] : result.datasets));
        setCursor(result.nextCursor);
      } catch (error) {
        if (sequence === request.current)
          setError(error instanceof Error ? error.message : "Datasets could not be loaded.");
      } finally {
        if (sequence === request.current) setBusy(false);
      }
    },
    [api],
  );

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      element.showModal();
      element.querySelector<HTMLInputElement>("input")?.focus();
    } else if (!open && element.open) {
      element.close();
      opener.current?.focus();
    }
  }, [open]);
  useEffect(() => {
    if (!open) {
      request.current += 1;
      candidateRequest.current += 1;
      return;
    }
    setQuery("");
    setCandidate(null);
    setCandidateBusy(false);
    setRecords([]);
    setCursor(null);
    void load();
  }, [load, open]);
  useEffect(() => {
    if (!open || busy || candidateBusy || !focusIsLost()) return;
    if (candidate) candidateChoice.current?.focus();
    else if (error) errorBox.current?.focus();
    else dialog.current?.querySelector<HTMLInputElement>("input")?.focus();
  }, [busy, candidate, candidateBusy, error, open]);

  async function review(record: DatasetSummary) {
    if (candidateBusy) return;
    const sequence = ++candidateRequest.current;
    setCandidateBusy(true);
    setError("");
    setCandidate(null);
    try {
      if (!record.approvedReleaseId) {
        const { dataset } = await api.get(record.id);
        if (sequence !== candidateRequest.current) return;
        // The server runs the same check. Here the person sees what is missing before the values.
        validateAnyDatasetRelease(dataset.workingRelease, { complete: true });
        setCandidate({
          release: dataset.workingRelease,
          draft: { id: dataset.id, baseVersion: dataset.version, requestId: crypto.randomUUID() },
        });
        return;
      }
      const projection = await api.figure({
        id: record.id,
        version: { mode: "pinned", releaseId: record.approvedReleaseId },
      });
      if (sequence !== candidateRequest.current) return;
      if (
        !isPublicFigureRelease(projection) ||
        projection.datasetId !== record.id ||
        projection.releaseId !== record.approvedReleaseId
      )
        throw new Error("The approved dataset response did not match this selection.");
      setCandidate({ release: isTableFigure(projection) ? projection : projection.release, projection });
    } catch (error) {
      if (sequence === candidateRequest.current)
        setError(error instanceof Error ? error.message : "The dataset could not be loaded.");
    } finally {
      if (sequence === candidateRequest.current) setCandidateBusy(false);
    }
  }

  async function choose(selected: Candidate) {
    if (candidateBusy) return;
    if (selected.projection) {
      onChoose(selected.projection);
      onClose();
      return;
    }
    const draft = selected.draft;
    if (!draft) return;
    const sequence = ++candidateRequest.current;
    setCandidateBusy(true);
    setError("");
    try {
      const { dataset } = await api.transition({ action: "approve", ...draft, expectedUseCount: 0 });
      const releaseId = dataset.approvedReleaseId;
      if (!releaseId) throw new Error("The dataset was not approved. Try again.");
      const projection = await api.figure({ id: draft.id, version: { mode: "pinned", releaseId } });
      if (sequence !== candidateRequest.current) return;
      if (!isPublicFigureRelease(projection) || projection.datasetId !== draft.id || projection.releaseId !== releaseId)
        throw new Error("The approved dataset response did not match this selection.");
      onChoose(projection);
      onClose();
    } catch (error) {
      if (sequence === candidateRequest.current)
        setError(error instanceof Error ? error.message : "The dataset could not be used. Try again.");
    } finally {
      if (sequence === candidateRequest.current) setCandidateBusy(false);
    }
  }

  const terms = query.trim().toLocaleLowerCase("en-US").split(/\s+/).filter(Boolean);
  const visible = records.filter((record) =>
    terms.every((term) =>
      [record.title, record.state, record.ownerName].join(" ").toLocaleLowerCase("en-US").includes(term),
    ),
  );

  return (
    <dialog
      className="dataset-picker-dialog"
      ref={dialog}
      aria-labelledby={`${searchId}-title`}
      onCancel={onClose}
      onClose={onClose}
    >
      <div className="dataset-picker-dialog__head">
        <div>
          <h2 id={`${searchId}-title`}>Choose a dataset</h2>
          <p>Review the values before you add the figure.</p>
        </div>
        <Button onClick={onClose}>Close</Button>
      </div>
      <label className="dataset-picker-dialog__search" htmlFor={searchId}>
        Search this dataset page
        <TextInput id={searchId} value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {busy && records.length === 0 ? <p role="status">Loading datasets…</p> : null}
      {error ? (
        <div ref={errorBox} tabIndex={-1} role="alert" className="dataset-figure-message dataset-figure-message--error">
          <p>{error}</p>
          <Button disabled={busy || candidateBusy} onClick={() => void load()}>
            Try again
          </Button>
        </div>
      ) : null}
      {!busy && !error && visible.length === 0 ? (
        <p>No datasets match this page. Drafts appear after staff save them.</p>
      ) : null}
      <ul className="dataset-picker-dialog__results">
        {visible.map((record) => {
          const status = availability(record, tables);
          const statusId = `${searchId}-${record.id}-status`;
          return (
            <li key={record.id} data-selected={selectedId === record.id || undefined}>
              <div>
                <strong>{record.title}</strong>
                <span id={statusId}>
                  <StatusBadge tone={status.available ? "success" : "neutral"}>{status.label}</StatusBadge>
                </span>
              </div>
              <Button
                disabled={!status.available || busy || candidateBusy}
                aria-describedby={statusId}
                onClick={() => void review(record)}
              >
                Review values
              </Button>
            </li>
          );
        })}
      </ul>
      {cursor ? (
        <Button disabled={busy || candidateBusy} onClick={() => void load(cursor)}>
          {busy ? "Loading…" : "Load more datasets"}
        </Button>
      ) : null}
      {candidate ? (
        <section className="dataset-picker-dialog__candidate" aria-label="Selected dataset">
          <div>
            <h3>{candidate.release.label}</h3>
            <StatusBadge tone={candidate.projection ? "success" : "neutral"}>
              {candidate.projection ? `Approved revision ${candidate.projection.revision}` : "Draft"}
            </StatusBadge>
          </div>
          <p className="dataset-picker-dialog__value">
            {"kind" in candidate.release
              ? `Table with ${candidate.release.rows.length.toLocaleString("en-US")} rows`
              : formatDatasetValue(candidate.release.value, candidate.release.unit)}
          </p>
          <dl>
            <div>
              <dt>Headline coverage</dt>
              <dd>
                {candidate.release.period.label} ({formatDatasetCoverage(candidate.release.period)})
              </dd>
            </div>
            <div>
              <dt>Geography</dt>
              <dd>{candidate.release.geography.label}</dd>
            </div>
            <div>
              <dt>Source</dt>
              <dd>
                <a href={candidate.release.source.url} target="_blank" rel="noopener noreferrer">
                  {candidate.release.source.publisher}, {candidate.release.source.title}
                  <span className="sr-only"> (opens in new tab)</span>
                </a>
              </dd>
            </div>
            <div>
              <dt>Source released</dt>
              <dd>
                <time dateTime={candidate.release.releasedOn}>{formatDatasetDate(candidate.release.releasedOn)}</time>
              </dd>
            </div>
            <div>
              <dt>Source verified</dt>
              <dd>
                <time dateTime={candidate.release.verifiedOn}>{formatDatasetDate(candidate.release.verifiedOn)}</time>
              </dd>
            </div>
          </dl>
          <p>
            {"kind" in candidate.release
              ? `Numbers for each row: ${candidate.release.columns.map(({ label }) => label).join(", ")}.`
              : candidate.release.chartText}
          </p>
          {candidate.draft ? <DraftValues release={candidate.release} /> : null}
          <Button
            ref={candidateChoice}
            variant="primary"
            disabled={candidateBusy}
            onClick={() => void choose(candidate)}
          >
            {candidate.projection ? "Use this approved dataset" : "Approve and use this dataset"}
          </Button>
        </section>
      ) : candidateBusy ? (
        <p role="status">Loading values…</p>
      ) : null}
    </dialog>
  );
}
