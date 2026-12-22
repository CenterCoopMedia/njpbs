import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { mentionMatches } from "../../lib/media-comment-threads";
import { useFloatingPosition } from "../ui/floating";
import { TextInput } from "../ui/Primitives";
import "./StaffPicker.css";

export interface StaffChoice {
  /** The text in the field. */
  text: string;
  /** The chosen account, or empty while the text names nobody. */
  uid: string;
}

export interface StaffPerson {
  uid: string;
  name: string;
  /** What tells this person apart from another one with the same name, such as the access level. */
  detail?: string;
}

export function staffLabel({ name, detail }: Pick<StaffPerson, "name" | "detail">): string {
  return detail ? `${name}, ${detail}` : name;
}

export const NO_STAFF_CHOICE: StaffChoice = { text: "", uid: "" };

/**
 * One staff member, found by typing any part of a name that starts a word. The list opens with everyone.
 * Up and Down move through it, Enter chooses, and Escape closes it.
 */
export function StaffPicker({
  id,
  people,
  choice,
  onChange,
  placeholder,
  disabled,
}: {
  id: string;
  people: readonly StaffPerson[];
  choice: StaffChoice;
  onChange: (choice: StaffChoice) => void;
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
  // A chosen name does not narrow the list, so opening it again offers everyone.
  const labeled = people.map((person) => ({ uid: person.uid, name: staffLabel(person) }));
  const found = mentionMatches(labeled, choice.uid ? "" : choice.text, people.length);
  const matches = found.flatMap((match) => people.find(({ uid }) => uid === match.uid) ?? []);
  const expanded = open && !disabled;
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

  function pick(person: StaffPerson) {
    onChange({ text: staffLabel(person), uid: person.uid });
    close();
  }

  function onType(text: string) {
    const wanted = text.trim().toLocaleLowerCase();
    // Two people can have one name, so a typed name chooses only when it is the only one.
    const named = people.filter((person) =>
      [person.name, staffLabel(person)].some((text) => text.toLocaleLowerCase() === wanted),
    );
    onChange({ text, uid: named.length === 1 ? named[0].uid : "" });
    setOpen(true);
    setActive(-1);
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
    } else if (event.key === "Enter" && expanded) {
      // The first Enter chooses. It must not also share.
      event.preventDefault();
      const chosen = matches[active] ?? (choice.text.trim() && matches.length === 1 ? matches[0] : undefined);
      if (chosen) pick(chosen);
      else if (choice.uid) close();
    }
  }

  return (
    <div ref={field}>
      <TextInput
        id={id}
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        aria-autocomplete="list"
        aria-controls={listId}
        aria-expanded={expanded}
        aria-activedescendant={expanded && active >= 0 ? `${listId}-${active}` : undefined}
        placeholder={placeholder}
        disabled={disabled}
        value={choice.text}
        onChange={(event) => onType(event.target.value)}
        onClick={() => setOpen(true)}
        onBlur={close}
        onKeyDown={onKeyDown}
      />
      <div
        ref={popup}
        className="staff-picker-popup"
        data-positioned={position ? "true" : "false"}
        hidden={!expanded}
        // Pressing the list or its scrollbar keeps focus in the field.
        onMouseDown={(event) => event.preventDefault()}
        style={position ? { left: position.left, top: position.top, width } : undefined}
      >
        <ul id={listId} role="listbox" aria-label="Staff members">
          {expanded
            ? matches.map((person, index) => (
                <li
                  key={person.uid}
                  id={`${listId}-${index}`}
                  ref={index === active ? activeOption : undefined}
                  role="option"
                  aria-selected={index === active}
                  onClick={() => pick(person)}
                >
                  <span>
                    {person.name}
                    {person.detail ? <small>{`, ${person.detail}`}</small> : null}
                  </span>
                </li>
              ))
            : null}
        </ul>
        {matches.length === 0 ? <p>No staff member has this name.</p> : null}
      </div>
      <span className="sr-only" role="status">
        {expanded && choice.text && !choice.uid
          ? matches.length
            ? `${matches.length} staff ${matches.length === 1 ? "member matches" : "members match"}.`
            : "No staff member has this name."
          : ""}
      </span>
    </div>
  );
}
