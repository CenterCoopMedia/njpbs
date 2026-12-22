import { useId } from "react";
import { Icon, type IconName } from "./Icon";
import { Tooltip } from "./Tooltip";
import { useControlSize } from "../../context/ControlSizingContext";
import "./SegmentedControl.css";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
}

export interface SegmentedControlProps<T extends string> {
  label: string;
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  /** Shows only the icon of each option, with its label as a tooltip and as its name for screen readers. */
  iconOnly?: boolean;
  /** The id of the checked radio, the group's one tab stop, so a dialog can focus the group. */
  id?: string;
}

// A radio group drawn as one bar. Native radios sharing a name give arrow-key movement,
// one tab stop and form semantics without custom key handling.
export function SegmentedControl<T extends string>({
  disabled = false,
  iconOnly = false,
  id,
  label,
  onChange,
  options,
  value,
}: SegmentedControlProps<T>) {
  const name = useId();
  const size = useControlSize() ?? "legacy";

  return (
    <div aria-label={label} className="ui-segmented" role="radiogroup" data-control-size={size}>
      {options.map((option) => {
        const face = (
          <label className="ui-segmented-option" key={option.value}>
            <input
              checked={option.value === value}
              className="ui-segmented-input"
              disabled={disabled}
              id={option.value === value ? id : undefined}
              name={name}
              onChange={() => onChange(option.value)}
              type="radio"
              value={option.value}
            />
            <span className="ui-segmented-face">
              {option.icon ? <Icon name={option.icon} /> : null}
              <span className={iconOnly ? "sr-only" : undefined}>{option.label}</span>
            </span>
          </label>
        );
        return iconOnly ? (
          <Tooltip content={option.label} key={option.value}>
            {face}
          </Tooltip>
        ) : (
          face
        );
      })}
    </div>
  );
}
