import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  DATASET_UNITS,
  isTableRelease,
  MAX_TABLE_COLUMNS,
  tableRowSlug,
  tableStructureChanges,
  type AnyDatasetRelease,
  type DatasetTableRelease,
  type DatasetTableRow,
} from "../../../packages/content-core/src/datasets";
import {
  fillTable,
  fillTableGroups,
  MAX_TABLE_FILE_BYTES,
  readTableFile,
  readTableNumber,
  tableNumberChanges,
  tableRowName,
  tableSampleRows,
  TableFileError,
  type TableFile,
} from "../../../packages/content-core/src/dataset-table-file";
import { measured } from "../lib/dataset-changes";
import {
  Field,
  GeographyFields,
  Options,
  PeriodFields,
  PermissionFields,
  SourceAndDateFields,
  TextField,
} from "./DatasetReleaseFields";
import { Button, InlineMessage, Select, Textarea } from "./ui/Primitives";

const count = (value: number, one: string, many = `${one}s`) =>
  `${value.toLocaleString("en-US")} ${value === 1 ? one : many}`;
const number = (value: number | null, unit: Parameters<typeof measured>[1]) => measured(value, unit) || "No number";

function problemsOf(error: unknown): string[] {
  if (error instanceof TableFileError) return error.problems;
  return [error instanceof Error ? error.message : "The file could not be read."];
}
async function openFile(file: File): Promise<TableFile> {
  // The size comes first, so a very large file is never read.
  if (file.size > MAX_TABLE_FILE_BYTES)
    throw new TableFileError(["The file is larger than 2 MB. Save only the sheet with the rows."]);
  return readTableFile(await file.text());
}
/** The titles above at least one number, or above missing values alone. An estimate can be missing for every row. */
function numberTitles(file: TableFile): string[] {
  return file.titles.filter((title, index) => {
    const values = file.rows.map((row) => readTableNumber(row.cells[index] ?? ""));
    return title && (values.some((value) => typeof value === "number") || values.every((value) => value === null));
  });
}
/** The value with new source columns. Its rows came from other columns, so they go. */
function withoutRows(value: DatasetTableRelease): DatasetTableRelease {
  return { ...value, rows: [], groups: undefined, total: undefined };
}
function newKey(value: DatasetTableRelease, title: string): string {
  const base = tableRowSlug(title).slice(0, 70) || "column";
  let key = base;
  for (let copy = 2; value.columns.some((column) => column.key === key); copy += 1) key = `${base}-${copy}`;
  return key;
}

function FileField({
  name,
  help,
  status,
  onFile,
}: {
  name: string;
  help: string;
  /** What the table holds now. It stands beside the button, so a person sees the result of the file. */
  status: string;
  onFile: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="dataset-table-file">
      <input
        ref={input}
        hidden
        type="file"
        accept=".csv,text/csv"
        aria-label={name}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          // The same file can be chosen again after a correction in the spreadsheet.
          event.currentTarget.value = "";
          if (file) onFile(file);
        }}
      />
      <Button onClick={() => input.current?.click()}>{name}</Button>
      <p role="status">{status}</p>
      <p>{help}</p>
    </div>
  );
}
function Problems({ problems }: { problems: string[] }) {
  return (
    <InlineMessage tone="error" title="The file was not read. The table did not change.">
      <ul>
        {problems.map((problem) => (
          <li key={problem}>{problem}</li>
        ))}
      </ul>
    </InlineMessage>
  );
}
function TitleField({
  name,
  value,
  titles,
  empty,
  onChange,
}: {
  name: string;
  value: string;
  titles: string[];
  empty: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field name={name}>
      <Select value={titles.includes(value) ? value : ""} onChange={(event) => onChange(event.target.value)}>
        <option value="">{empty}</option>
        {titles.map((title) => (
          <option key={title} value={title}>
            {title}
          </option>
        ))}
      </Select>
    </Field>
  );
}
function RowsTable({ value, rows, caption }: { value: DatasetTableRelease; rows: DatasetTableRow[]; caption: string }) {
  return (
    <div className="dataset-table-scroll" role="region" aria-label={caption} tabIndex={0}>
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Code</th>
            <th scope="col">{value.rowLabel || "Name"}</th>
            {value.columns.map((column) => (
              <th key={column.key} scope="col">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>{row.id}</td>
              <th scope="row">{tableRowName(row)}</th>
              {value.columns.map((column, index) => (
                <td key={column.key}>{number(row.values[index], column.unit)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type TableChange = (next: Partial<DatasetTableRelease>) => void;
/** Which columns of the file fill the table. A new choice removes the rows that came from the old one. */
function ColumnChoices({
  value,
  file,
  onChange: remap,
}: {
  value: DatasetTableRelease;
  file: TableFile;
  onChange: TableChange;
}) {
  const { upload } = value;
  const titles = useMemo(() => file.titles.filter(Boolean), [file]);
  const numbers = useMemo(() => numberTitles(file), [file]);
  return (
    <>
      <div className="dataset-field-grid">
        <TitleField
          name="Column with the code"
          value={upload.id}
          titles={titles}
          empty="Choose a column"
          onChange={(id) => remap({ upload: { ...upload, id } })}
        />
        <TitleField
          name="Column with the name"
          value={upload.name}
          titles={titles}
          empty="Choose a column"
          onChange={(name) => remap({ upload: { ...upload, name }, rowLabel: value.rowLabel || name.slice(0, 60) })}
        />
        <TitleField
          name="Column with the group (optional)"
          value={upload.group ?? ""}
          titles={titles}
          empty="No groups"
          onChange={(group) =>
            remap({
              upload: { ...upload, group: group || undefined },
              groupLabel: group ? value.groupLabel || group.slice(0, 60) : undefined,
            })
          }
        />
        <TextField
          name="Name of the total row in the file (optional)"
          path="upload.total"
          value={upload.total ?? ""}
          onChange={(total) => remap({ upload: { ...upload, total: total || undefined } })}
        />
      </div>
      <TitleField
        name={`Add a number column (${value.columns.length} of ${MAX_TABLE_COLUMNS})`}
        value=""
        titles={
          value.columns.length < MAX_TABLE_COLUMNS ? numbers.filter((title) => !upload.values.includes(title)) : []
        }
        empty="Choose a column"
        onChange={(title) => {
          if (title)
            remap({
              columns: [...value.columns, { key: newKey(value, title), label: title.slice(0, 160), unit: "number" }],
              upload: { ...upload, values: [...upload.values, title] },
            });
        }}
      />
    </>
  );
}
function ColumnList({
  value,
  onChange: change,
  onRemove,
}: {
  value: DatasetTableRelease;
  onChange: TableChange;
  onRemove: (index: number) => void;
}) {
  const { upload } = value;
  return (
    <div className="dataset-categories">
      {value.columns.map((column, index) => {
        const update = (next: Partial<typeof column>) =>
          change({ columns: value.columns.map((item, at) => (at === index ? { ...item, ...next } : item)) });
        return (
          <div key={column.key} className="dataset-table-column">
            <TextField
              name={`Column ${index + 1} title`}
              path={`columns.${index}.label`}
              maxLength={160}
              value={column.label}
              onChange={(label) => update({ label })}
            />
            <Options
              name={`Column ${index + 1} unit`}
              path={`columns.${index}.unit`}
              value={column.unit}
              options={DATASET_UNITS}
              onChange={(unit) => update({ unit: unit as typeof column.unit })}
            />
            <Button aria-label={`Remove column ${index + 1}`} data-remove-column onClick={() => onRemove(index)}>
              Remove
            </Button>
            <p>From the file column “{upload.values[index]}”.</p>
          </div>
        );
      })}
    </div>
  );
}

/** "unplaced" means that a chosen file is not in the table: it was refused, or its columns are not chosen yet. */
export type FileReading = "reading" | "done" | "unplaced";
/** Reads files one after the other, so the figures for each group go into the rows that were chosen before them. */
function useFileQueue(onReading: (state: FileReading) => void) {
  const files = useRef({ waiting: 0, last: Promise.resolve(), unplaced: false, closed: false });
  useEffect(() => {
    const queue = files.current;
    queue.closed = false;
    return () => {
      // A file that finishes after this form closed belongs to no release.
      queue.closed = true;
      onReading("done");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the form closes
  }, []);
  function readNext(chosen: File, use: (source: TableFile) => boolean, refuse: (problems: string[]) => void) {
    const queue = files.current;
    if (!queue.waiting++) {
      queue.unplaced = false;
      onReading("reading");
    }
    queue.last = queue.last.then(async () => {
      try {
        const source = await openFile(chosen);
        if (!queue.closed && !use(source)) queue.unplaced = true;
      } catch (error) {
        queue.unplaced = true;
        if (!queue.closed) refuse(problemsOf(error));
      }
      if (!--queue.waiting && !queue.closed) onReading(queue.unplaced ? "unplaced" : "done");
    });
  }
  /** The table holds the rows of the last file. A file that is still being read keeps its own turn. */
  function placed() {
    files.current.unplaced = false;
    if (!files.current.waiting) onReading("done");
  }
  return { readNext, placed };
}

/** The form of a table release. Its rows only come from a file, so nobody types 564 towns. */
export function DatasetTableFields({
  value,
  comparison,
  onChange,
  onReading,
}: {
  value: DatasetTableRelease;
  /** The approved release of this draft, or null when it could not be read. The result stands below the file, so a new file moves nothing above it. */
  comparison?: { approved: AnyDatasetRelease | null; busy: boolean; onRetry: () => void };
  onChange: (value: DatasetTableRelease) => void;
  /** A file is being read. A save must wait, because its answer would replace the rows of the file. */
  onReading: (state: FileReading) => void;
}) {
  const [file, setFile] = useState<TableFile | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [groupProblems, setGroupProblems] = useState<string[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const { upload } = value;
  const ready = Boolean(upload.id && upload.name && value.columns.length);
  const change = (next: Partial<DatasetTableRelease>) => onChange({ ...value, ...next });
  // A person can edit the form while a file is read, so its result goes into the latest value.
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
  }, [value]);
  const put = (next: DatasetTableRelease) => {
    latest.current = next;
    onChange(next);
  };
  const { readNext, placed } = useFileQueue(onReading);
  const section = useRef<HTMLFieldSetElement>(null);
  const removed = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (removed.current === null) return;
    const buttons = section.current?.querySelectorAll<HTMLElement>("[data-remove-column]") ?? [];
    const next = buttons[Math.min(removed.current, buttons.length - 1)] ?? section.current?.querySelector("button");
    removed.current = null;
    next?.focus();
  }, [value.columns.length]);
  const remap = (next: Partial<DatasetTableRelease>) => {
    setNotes([]);
    onChange(withoutRows({ ...value, ...next }));
  };

  function fillFrom(source: TableFile) {
    const { rows, total, notes } = fillTable(latest.current, source);
    setProblems([]);
    setNotes(notes);
    put({ ...latest.current, rows, total, groups: undefined });
  }
  function fill(source: TableFile) {
    try {
      fillFrom(source);
      placed();
    } catch (error) {
      setProblems(problemsOf(error));
    }
  }
  function choose(chosen: File) {
    setNotes([]);
    setGroupProblems([]);
    readNext(
      chosen,
      (source) => {
        setFile(source);
        setProblems([]);
        // A later file has the same columns, so it fills the table at once.
        const { upload, columns } = latest.current;
        if (!upload.id || !upload.name || !columns.length) return false;
        fillFrom(source);
        return true;
      },
      setProblems,
    );
  }
  function chooseGroups(chosen: File) {
    readNext(
      chosen,
      (source) => {
        const groups = fillTableGroups(latest.current, source);
        setGroupProblems([]);
        put({ ...latest.current, groups });
        return true;
      },
      setGroupProblems,
    );
  }
  const groupCount = new Set(value.rows.map((row) => row.group)).size;
  const groupName = value.groupLabel?.trim() || "group";
  const status = value.rows.length
    ? `The table has ${count(value.rows.length, "row")}${upload.group ? ` in ${count(groupCount, "group")}` : ""}${value.total ? `, and a total for ${value.total.name}` : ""}.`
    : ready && file
      ? "The table has no rows. Select Read the rows."
      : file
        ? "The table has no rows. Choose the columns, then select Read the rows."
        : "The table has no rows.";

  return (
    <div className="dataset-fields">
      <fieldset>
        <legend>Table and reporting period</legend>
        <TextField name="Table title" path="label" value={value.label} onChange={(label) => change({ label })} />
        <PeriodFields value={value.period} onChange={(period) => change({ period })} />
        <GeographyFields value={value.geography} onChange={(geography) => change({ geography })} />
      </fieldset>
      <SourceAndDateFields value={value} onChange={change} />
      <fieldset ref={section} data-dataset-path="rows">
        <legend>Rows from a file</legend>
        <FileField
          name="Choose a CSV file"
          status={status}
          help="In the spreadsheet, open the sheet with the rows and save it as CSV UTF-8. At most 2 MB and 3,000 rows. Boardwalk checks the whole file before it changes the table."
          onFile={choose}
        />
        {problems.length ? <Problems problems={problems} /> : null}
        {file ? <ColumnChoices value={value} file={file} onChange={remap} /> : null}
        {value.columns.length ? (
          <ColumnList
            value={value}
            onChange={change}
            onRemove={(index) => {
              removed.current = index;
              remap({
                columns: value.columns.filter((_, at) => at !== index),
                upload: { ...upload, values: upload.values.filter((_, at) => at !== index) },
              });
            }}
          />
        ) : null}
        {file ? (
          <Button className="dataset-table-read" disabled={!ready} onClick={() => fill(file)}>
            Read the rows
          </Button>
        ) : null}
        {upload.name ? (
          <div className="dataset-field-grid">
            <TextField
              name="What one row is, such as Town"
              path="rowLabel"
              maxLength={60}
              value={value.rowLabel}
              onChange={(rowLabel) => change({ rowLabel })}
            />
            {upload.group ? (
              <TextField
                name="What one group is, such as County"
                path="groupLabel"
                maxLength={60}
                value={value.groupLabel ?? ""}
                onChange={(groupLabel) => change({ groupLabel })}
              />
            ) : null}
          </div>
        ) : null}
        {notes.map((note) => (
          <InlineMessage key={note} tone="info">
            {note}
          </InlineMessage>
        ))}
        {value.rows.length ? (
          <RowsTable value={value} rows={tableSampleRows(value.rows)} caption="Compare these rows with the source" />
        ) : null}
      </fieldset>
      {upload.group && value.rows.length ? (
        <fieldset data-dataset-path="groups">
          <legend>Figures for each {groupName} (optional)</legend>
          <FileField
            name={`Choose a CSV file for each ${groupName}`}
            status={
              value.groups ? `The table has figures for ${count(value.groups.length, "group")}.` : "No figures yet."
            }
            help="Use the figures of the source. The file needs the same column titles. Boardwalk does not calculate these figures."
            onFile={chooseGroups}
          />
          {groupProblems.length ? <Problems problems={groupProblems} /> : null}
          {value.groups ? (
            <Button className="dataset-table-read" onClick={() => change({ groups: undefined })}>
              Remove these figures
            </Button>
          ) : null}
        </fieldset>
      ) : null}
      {comparison ? <DatasetTableChanges {...comparison} release={value} /> : null}
      <Field name="Method">
        <Textarea
          rows={3}
          maxLength={4000}
          value={value.methodNote}
          onChange={(event) => change({ methodNote: event.target.value })}
        />
      </Field>
      <PermissionFields value={value} onChange={change} />
    </div>
  );
}

const FIRST_CHANGES = 12;
/** What differs from the last approved table: first the rows and columns, then the largest changes in the numbers. */
export function DatasetTableChanges({
  approved,
  release,
  busy,
  onRetry,
}: {
  approved: AnyDatasetRelease | null;
  release: DatasetTableRelease;
  busy: boolean;
  onRetry: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <section className="dataset-changes" aria-label="Compared with the last approved release">
      <h3 ref={heading} tabIndex={-1}>
        Compared with the last approved release
      </h3>
      {!approved || !isTableRelease(approved) ? (
        <>
          <p>The approved version could not be read, so the changes are not shown.</p>
          {/* The comparison replaces this button, so the focus goes to the heading, which stays. */}
          <Button
            disabled={busy}
            onClick={() => {
              heading.current?.focus();
              onRetry();
            }}
          >
            Try again
          </Button>
        </>
      ) : release.rows.length ? (
        <TableComparison approved={approved} release={release} />
      ) : (
        <p>The changes show here after you choose a file.</p>
      )}
    </section>
  );
}
function TableComparison({ approved, release }: { approved: DatasetTableRelease; release: DatasetTableRelease }) {
  const structure = useMemo(() => tableStructureChanges(approved, release), [approved, release]);
  const numbers = useMemo(() => tableNumberChanges(approved, release), [approved, release]);
  return (
    <>
      {structure.length ? (
        <InlineMessage
          tone="warning"
          title={`The rows or columns differ (${structure.length.toLocaleString("en-US")})`}
        >
          <div>
            <ul>
              {structure.slice(0, FIRST_CHANGES).map((change) => (
                <li key={change}>{change}</li>
              ))}
            </ul>
            {structure.length > FIRST_CHANGES ? <p>And {structure.length - FIRST_CHANGES} more.</p> : null}
            <p>If this is right, give the reason in the change note. Approval needs it.</p>
          </div>
        </InlineMessage>
      ) : (
        <p>The rows and columns are the same.</p>
      )}
      {numbers.length ? (
        <div className="dataset-table-scroll" role="region" aria-label="Largest changes" tabIndex={0}>
          <table>
            <caption>
              Largest changes, {Math.min(FIRST_CHANGES, numbers.length)} of {numbers.length.toLocaleString("en-US")}
            </caption>
            <thead>
              <tr>
                <th scope="col">Row</th>
                <th scope="col">Column</th>
                <th scope="col">Approved now</th>
                <th scope="col">After approval</th>
                <th scope="col">Change</th>
              </tr>
            </thead>
            <tbody>
              {numbers.slice(0, FIRST_CHANGES).map((change) => (
                <tr key={`${change.id} ${change.column}`}>
                  <th scope="row">{change.name}</th>
                  <td>{change.column}</td>
                  <td>{number(change.before, change.unitBefore)}</td>
                  <td>{number(change.after, change.unit)}</td>
                  <td>
                    {change.percent === null ? "None" : `${change.percent > 0 ? "+" : ""}${change.percent.toFixed(1)}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>No number changed.</p>
      )}
    </>
  );
}
