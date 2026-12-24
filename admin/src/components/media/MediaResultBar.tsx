import type { RefObject } from "react";
import { itemRange, resultStatus } from "../../lib/media-filters";
import type { CursorItems } from "../../lib/media-paging";
import { MediaPaging } from "./MediaPaging";
import "./MediaResultBar.css";

interface MediaResultBarBase {
  /** A keyword search applies, so the count reads "keyword results". */
  keyword: boolean;
  page: number;
  /** A newer list is loading; the count stays and reads ", updating". */
  refreshing?: boolean;
  /** Applied filter labels, heard before the count. */
  filterLabels?: readonly string[];
  /** The start of the items, where a newly loaded page takes staff. */
  pageStartRef?: RefObject<HTMLElement | null>;
}

export type MediaResultBarProps = MediaResultBarBase &
  (
    | { paging?: undefined; total: number; pageCount: number; onPage: (page: number) => void }
    | {
        paging: "cursor";
        pageCount: null;
        isLastPage: boolean;
        /** The kind of file in the list, such as Images. */
        label: string;
        items: CursorItems;
        onFirst: () => void;
        onPrevious: () => void;
        onNext: () => void;
      }
  );

function cursorStatus({ items, keyword, label, isLastPage, page }: Extract<MediaResultBarProps, { paging: "cursor" }>) {
  if (items.shown === 0 && !isLastPage) return "No matches on this page. Continue to search more items.";
  // A list of one page has no positions to show.
  if (items.shown === 0 || (page === 1 && isLastPage))
    return `${items.shown} ${keyword ? "keyword " : ""}${items.shown === 1 ? "result" : "results"}`;
  return `${label} ${itemRange(items)}${keyword ? " keyword results" : ""}`;
}

// The one result bar under the grid. One status
// node stays mounted and only its text changes, so a refresh is announced once. Paging is a
// nav with its own classes, so the older .media-result-bar > div rules never reach it.
export function MediaResultBar(props: MediaResultBarProps) {
  const { filterLabels = [], keyword, page, refreshing = false } = props;
  const hidden = filterLabels.length ? `Filtered by ${filterLabels.join(", ")}. ` : "";
  const status =
    props.paging === "cursor"
      ? { hidden, text: `${cursorStatus(props)}${refreshing ? ", updating" : ""}` }
      : resultStatus({ total: props.total, keyword, page, pageCount: props.pageCount, refreshing, filterLabels });
  const count = status.text.match(/^(?:[\d,]+ (?:keyword )?results?|\D+[\d,]+(?:–[\d,]+)?)/)?.[0] ?? "";

  return (
    <div className="media-result-bar">
      <p className="media-result-status" role="status">
        {status.hidden ? <span className="sr-only">{status.hidden}</span> : null}
        <strong>{count}</strong>
        {status.text.slice(count.length)}
      </p>
      {props.paging === "cursor" ? (
        page > 1 || !props.isLastPage ? (
          <MediaPaging
            mode="cursor"
            label="Media pages"
            page={page}
            isLastPage={props.isLastPage}
            items={props.items}
            loading={refreshing}
            pageStartRef={props.pageStartRef}
            onFirst={props.onFirst}
            onPrevious={props.onPrevious}
            onNext={props.onNext}
          />
        ) : null
      ) : props.pageCount > 1 ? (
        <MediaPaging
          mode="numbered"
          label="Media pages"
          page={page}
          pageCount={props.pageCount}
          loading={refreshing}
          pageStartRef={props.pageStartRef}
          onPage={props.onPage}
          showStatus={false}
        />
      ) : null}
    </div>
  );
}
