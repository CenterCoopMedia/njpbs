import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { MAX_SHOOT_LOCATION_LENGTH, shootLocationProblem } from "../../../../packages/content-core/src/shoot-location";
import { looksLikeAddress, shootLocationMatches } from "../../lib/shoot-location";
import { useFloatingPosition } from "../ui/floating";
import { TextInput } from "../ui/Primitives";
import "./StaffPicker.css";
import "./ShootLocationField.css";

/**
 * Where a photo or video was shot: any place name, with New Jersey towns and counties offered while
 * staff type. Up and Down move through the list, Enter chooses, and Escape closes it. Text that is
 * not in the list stays as typed.
 */
export function ShootLocationField({
  id,
  label,
  value,
  onChange,
  placeholder,
  disabled,
}: {
  id: string;
  /** The accessible name, for a field without its own label element. */
  label?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const field = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const activeOption = useRef<HTMLLIElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [width, setWidth] = useState<number>();
  const matches = open ? shootLocationMatches(value) : [];
  const expanded = matches.length > 0 && !disabled;
  const problem = shootLocationProblem(value);
  const hint = !problem && looksLikeAddress(value);
  const position = useFloatingPosition(
    expanded,
    () => field.current?.getBoundingClientRect() ?? null,
    popup,
    "bottom-start",
    () => field.current,
  );

  useLayoutEffect(() => {
    if (expanded) setWidth(field.current?.getBoundingClientRect().width || undefined);
  }, [expanded]);
  useEffect(() => {
    activeOption.current?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  function close() {
    setOpen(false);
    setActive(-1);
  }

  function pick(place: string) {
    onChange(place);
    close();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setOpen(true);
      if (matches.length) {
        setActive((index) =>
          index < 0 && step < 0 ? matches.length - 1 : (index + step + matches.length) % matches.length,
        );
      }
    } else if (event.key === "Escape" && expanded) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Enter" && expanded && matches[active]) {
      // Enter chooses the marked place. It must not also save the form.
      event.preventDefault();
      pick(matches[active]);
    }
  }

  return (
    <div ref={field} className="shoot-location-field">
      <TextInput
        id={id}
        aria-label={label}
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-controls={listId}
        aria-expanded={expanded}
        aria-activedescendant={expanded && active >= 0 ? `${listId}-${active}` : undefined}
        aria-describedby={problem || hint ? `${listId}-note` : undefined}
        aria-invalid={problem ? true : undefined}
        placeholder={placeholder || "Town, county or other place"}
        maxLength={MAX_SHOOT_LOCATION_LENGTH}
        disabled={disabled}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onBlur={close}
        onKeyDown={onKeyDown}
      />
      {problem ? (
        <span className="field-error" id={`${listId}-note`}>
          {problem}
        </span>
      ) : null}
      {hint ? (
        <span className="field-hint" id={`${listId}-note`}>
          Enter a town or a place name, not a street address.
        </span>
      ) : null}
      <div
        ref={popup}
        className="staff-picker-popup"
        data-positioned={position ? "true" : "false"}
        hidden={!expanded}
        // Pressing the list or its scrollbar keeps focus in the field.
        onMouseDown={(event) => event.preventDefault()}
        style={position ? { left: position.left, top: position.top, width } : undefined}
      >
        <ul id={listId} role="listbox" aria-label="New Jersey towns and counties">
          {expanded
            ? matches.map((place, index) => (
                <li
                  key={place}
                  id={`${listId}-${index}`}
                  ref={index === active ? activeOption : undefined}
                  role="option"
                  aria-selected={index === active}
                  onClick={() => pick(place)}
                >
                  {place}
                </li>
              ))
            : null}
        </ul>
      </div>
      <span className="sr-only" role="status">
        {expanded ? `${matches.length} ${matches.length === 1 ? "place matches" : "places match"}.` : ""}
      </span>
    </div>
  );
}
