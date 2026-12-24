import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { hideAfterInstant } from "../../../packages/content-core/src/section-hide";
import type { AdminBlock } from "../lib/block-factory";
import {
  canSetHideAfter,
  hideAfterFieldValue,
  hideAfterLabel,
  hideAfterTime,
  resolveHideAfter,
} from "../lib/hide-after";
import { Menu } from "./ui/Menu";
import { Popover } from "./ui/Popover";
import { Button, Select, TextInput } from "./ui/Primitives";
import "./hide-after.css";

/** "Hides Dec. 31, 11:59 PM", which turns into "Hidden since" while the editor is open. */
export function HideAfterLabel({ hideAfter, className }: { hideAfter: string; className: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const instant = hideAfterInstant(hideAfter);
    if (instant === null || instant <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2 ** 31 - 1, Math.max(1, instant - Date.now())));
    return () => clearTimeout(timer);
  }, [hideAfter, now]);
  return <span className={className}>{hideAfterLabel(hideAfter, now)}</span>;
}

/** A section's actions menu, with "Hide after…" before Duplicate on a section that can have a time. */
export function HideAfterMenu({
  block,
  items,
  name,
  onHideAfter,
  ...menu
}: Omit<ComponentProps<typeof Menu>, "variant"> & {
  block: AdminBlock;
  name: string;
  onHideAfter?: (id: string, hideAfter: string | undefined) => void;
}) {
  // The panel gives focus back to its anchor, so the anchor is the menu button itself.
  const anchor = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const available = onHideAfter !== undefined && canSetHideAfter(block);
  const duplicate = items.findIndex((item) => item.key === "duplicate");
  const withTime = [...items];
  if (available)
    withTime.splice(Math.max(0, duplicate), 0, {
      key: "hide-after",
      label: "Hide after…",
      icon: "calendar",
      onSelect: () => setOpen(true),
    });
  return (
    <span
      ref={(node) => {
        anchor.current = node?.querySelector("button") ?? null;
      }}
    >
      <Menu {...menu} variant="ghost" items={withTime} />
      {available ? (
        <Popover
          anchorRef={anchor}
          label={`Hide ${name} after`}
          open={open && !menu.disabled}
          onOpenChange={setOpen}
          placement="bottom-end"
        >
          <HideAfterForm
            hideAfter={block.hideAfter}
            onChange={(value) => {
              onHideAfter(block.id, value);
              setOpen(false);
              anchor.current?.focus();
            }}
          />
        </Popover>
      ) : null}
    </span>
  );
}

function HideAfterForm({
  hideAfter,
  onChange,
}: {
  hideAfter?: string;
  onChange: (hideAfter: string | undefined) => void;
}) {
  const id = useId();
  const [value, setValue] = useState(() => hideAfterFieldValue(hideAfter, Date.now()));
  // A stored time in the hour that repeats keeps its own occurrence.
  const [occurrence, setOccurrence] = useState(hideAfter ?? "");
  const [refusal, setRefusal] = useState<string | null>(null);
  const { options, instant, error } = resolveHideAfter(value, occurrence, Date.now());
  const message =
    refusal ?? (instant ? `Readers stop seeing it ${hideAfterTime(Date.parse(instant), Date.now())}.` : error);

  return (
    <div className="hide-after-form">
      <label htmlFor={`${id}-time`}>Hide after (Eastern time)</label>
      <TextInput
        id={`${id}-time`}
        type="datetime-local"
        step={60}
        value={value}
        aria-describedby={`${id}-help ${id}-result`}
        aria-invalid={Boolean(value && error)}
        onChange={(event) => {
          setValue(event.currentTarget.value);
          setOccurrence("");
          setRefusal(null);
        }}
      />
      {options.length > 1 ? (
        <>
          <label htmlFor={`${id}-occurrence`}>Which one?</label>
          <Select
            id={`${id}-occurrence`}
            value={occurrence}
            onChange={(event) => {
              setOccurrence(event.currentTarget.value);
              setRefusal(null);
            }}
          >
            <option value="">Choose EDT or EST</option>
            {options.map((option) => (
              <option key={option.instant} value={option.instant}>
                {option.label}
              </option>
            ))}
          </Select>
        </>
      ) : null}
      <p id={`${id}-result`} aria-live="polite" className={error ? "error-text" : undefined}>
        {message}
      </p>
      <p id={`${id}-help`} className="muted">
        Publish the page once. The section then hides by itself.
      </p>
      <div className="button-row">
        <Button
          variant="primary"
          disabled={!instant}
          onClick={() => {
            // The clock moved on while the panel was open.
            const current = resolveHideAfter(value, occurrence, Date.now());
            if (current.instant) onChange(current.instant);
            else setRefusal(current.error);
          }}
        >
          Set time
        </Button>
        {hideAfter !== undefined ? <Button onClick={() => onChange(undefined)}>Remove time</Button> : null}
      </div>
    </div>
  );
}
