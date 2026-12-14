// #1490 prototype: flips the media library between today's layout and the proposed one.
import { SegmentedControl } from "../ui/SegmentedControl";
import { setMediaUiVariant, useMediaUiVariant, type MediaUiVariant } from "../../lib/media-ui-variant";
import "./MediaUiVariantSwitch.css";

export function MediaUiVariantSwitch() {
  const variant = useMediaUiVariant();
  return (
    <div className="media-ui-variant-switch">
      <span>Layout</span>
      <SegmentedControl<MediaUiVariant>
        label="Media library layout"
        value={variant}
        onChange={setMediaUiVariant}
        options={[
          { value: "current", label: "Current" },
          { value: "proposed", label: "Proposed" },
          { value: "sheets", label: "Sheets (narrow)" },
        ]}
      />
    </div>
  );
}
