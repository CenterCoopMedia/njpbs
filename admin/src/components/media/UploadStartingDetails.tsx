// What every file in this upload starts with (#1490): the collection, credit, license and WebP choice.
// The form shows them in one line, because most uploads need no change. "Change" opens the four
// fields for this upload only, and "Save as my defaults" keeps them on the account for later
// uploads. Nothing here is required, and a file's own details still win over these.
import { useId, useState, type ReactNode } from "react";
import { MAX_UPLOAD_CREDIT_LENGTH, MAX_UPLOAD_LICENSE_LENGTH, type UploadDefaults } from "../../lib/upload-defaults";
import { Button, TextInput } from "../ui/Primitives";

function startingLine(collection: string, value: UploadDefaults, webp: boolean): string {
  const missing = [collection ? "" : "collection", value.credit ? "" : "credit", value.license ? "" : "license"].filter(
    Boolean,
  );
  return [
    collection,
    value.credit && `Credit: ${value.credit}`,
    value.license && `License: ${value.license}`,
    missing.length ? `No ${missing.join(", ").replace(/, ([^,]*)$/, " or $1")}` : "",
    webp ? (value.optimizeToWebp ? "WebP" : "No WebP") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function UploadStartingDetails({
  value,
  saved,
  collectionText,
  collectionField,
  webp,
  disabled,
  onCredit,
  onLicense,
  onOptimizeToWebp,
  onSave,
}: {
  /** The values on screen, trimmed, in the shape the account keeps. */
  value: UploadDefaults;
  /** The account's defaults. */
  saved: UploadDefaults;
  collectionText: string;
  collectionField: ReactNode;
  /** Whether this upload can hold photos, which the WebP choice is for. */
  webp: boolean;
  disabled: boolean;
  onCredit: (credit: string) => void;
  onLicense: (license: string) => void;
  onOptimizeToWebp: (optimize: boolean) => void;
  onSave: (value: UploadDefaults) => Promise<void>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  // The typed text keeps its spaces while staff type; the saved value does not.
  const [credit, setCredit] = useState(value.credit);
  const [license, setLicense] = useState(value.license);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const same = (Object.keys(saved) as (keyof UploadDefaults)[]).every((key) => saved[key] === value[key]);
  async function save() {
    setSaving(true);
    setError("");
    try {
      await onSave(value);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="upload-dialog-starting" aria-labelledby={`${id}-title`}>
      <div className="upload-dialog-starting-line">
        <p>
          <strong id={`${id}-title`}>Every file starts with</strong>
          <span>{startingLine(collectionText, value, webp)}</span>
        </p>
        <Button
          aria-expanded={open}
          aria-controls={open ? `${id}-fields` : undefined}
          aria-label="Change what every file starts with"
          onClick={() => setOpen(!open)}
        >
          Change
        </Button>
      </div>
      {open ? (
        <div id={`${id}-fields`} className="upload-dialog-starting-fields">
          {collectionField}
          <label>
            Credit for every file
            <TextInput
              value={credit}
              maxLength={MAX_UPLOAD_CREDIT_LENGTH}
              disabled={disabled}
              onChange={(event) => {
                setCredit(event.target.value);
                onCredit(event.target.value.trim());
              }}
            />
          </label>
          <label>
            License for every file
            <TextInput
              value={license}
              maxLength={MAX_UPLOAD_LICENSE_LENGTH}
              disabled={disabled}
              onChange={(event) => {
                setLicense(event.target.value);
                onLicense(event.target.value.trim());
              }}
            />
          </label>
          {webp ? (
            <label className="upload-dialog-check">
              <input
                type="checkbox"
                checked={value.optimizeToWebp}
                disabled={disabled}
                onChange={(event) => onOptimizeToWebp(event.target.checked)}
              />
              Make JPEG and PNG files smaller, as WebP
            </label>
          ) : null}
          <div className="upload-dialog-starting-save">
            {same ? (
              <p role="status">These are your defaults. Each new upload starts with them.</p>
            ) : (
              <>
                <p>This upload only.</p>
                <Button disabled={saving} onClick={() => void save()}>
                  {saving ? "Saving…" : "Save as my defaults"}
                </Button>
              </>
            )}
          </div>
          {error ? (
            <p role="alert" className="upload-dialog-error">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
