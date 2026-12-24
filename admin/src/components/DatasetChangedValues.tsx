import { useMemo, useRef, useState } from "react";
import type { AnyDatasetRelease } from "../../../packages/content-core/src/datasets";
import { datasetChanges } from "../lib/dataset-changes";
import { Button } from "./ui/Primitives";

/** The first rows answer most checks. A correction can change 240 observations, so the rest open on request. */
const FIRST_ROWS = 12;

/** What a correction changes in the approved release, for the person who makes it and the person who approves it. */
export function DatasetChangedValues({
  approved,
  release,
  busy,
  onRetry,
}: {
  /** The dialog reads this before it shows the dataset, so the table does not move the fields below it. */
  approved: AnyDatasetRelease | null;
  release: AnyDatasetRelease;
  busy: boolean;
  onRetry: () => void;
}) {
  const [all, setAll] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const changes = useMemo(() => (approved ? datasetChanges(approved, release) : []), [approved, release]);
  const shown = all ? changes : changes.slice(0, FIRST_ROWS);
  return (
    <section className="dataset-changes" aria-label="Changed values">
      <h3 ref={heading} tabIndex={-1}>
        Changed values
      </h3>
      {!approved ? (
        <>
          <p>The approved version could not be read, so the changes are not shown.</p>
          {/* The table replaces this button, so the focus goes to the heading, which stays. */}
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
      ) : !changes.length ? (
        <p>Nothing differs from the approved version yet.</p>
      ) : (
        <>
          <div className="dataset-table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">Approved now</th>
                  <th scope="col">After approval</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((change) => (
                  <tr key={change.field}>
                    <th scope="row">{change.field}</th>
                    <td>{change.before || "None"}</td>
                    <td>{change.after || "None"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* The same button stays, so a person on the keyboard keeps their place. */}
          {changes.length > FIRST_ROWS ? (
            <Button aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? `Show the first ${FIRST_ROWS} changes` : `Show all ${changes.length} changes`}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
