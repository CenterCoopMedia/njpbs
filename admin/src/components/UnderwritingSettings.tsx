import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  DEFAULT_UNDERWRITING_LABEL,
  PUBLIC_UNDERWRITING_SETTINGS_ID,
  currentCmsSettingsSchemaFor,
  projectPublishedCmsSettings,
  validateCmsSettingsValues,
} from "../../../packages/content-core/src/cms-settings";
import {
  MAX_UNDERWRITING_ITEMS,
  UNDERWRITING_CREATIVE_SIZES,
  UNDERWRITING_OPTIONAL_CREATIVES,
  UNDERWRITING_SPOT_CREATIVES,
  type PublicUnderwritingSettingsValues,
  type UnderwritingCreativeSize,
  type UnderwritingItem,
  type UnderwritingSite,
  type UnderwritingSpot,
} from "../../../packages/content-core/src/public-underwriting";
import type { EditorField } from "../../../packages/content-core/src/editor-admin";
import { useSettingsPublication } from "../hooks/useSettingsPublication";
import {
  isConflictError,
  settingsPublicationRefusalMessage,
  type GetSettingsResponse,
  type MediaCategoryDefinition,
  type MutateSettingsResponse,
  type PublishSettingsRequest,
  type SaveSettingsRequest,
} from "../lib/functions";
import { FieldRenderer } from "./FieldRenderer";
import type { MediaPickerLoader } from "./MediaPickerDialog";
import type { MediaUploader } from "./media/useMediaUploadQueue";
import { SettingsPublicationStatus } from "./SettingsPublicationStatus";
import { ActionControl } from "./ui/ActionControl";
import { AsyncActionButton, Button, InlineMessage, Panel, TextInput } from "./ui/Primitives";
import { LoadingIndicator } from "./ui/LoadingIndicator";
import { SettingsInspector, useSettingsDirty } from "./SettingsWorkspace";
import "./CoverageLabelsSettings.css";

export { PUBLIC_UNDERWRITING_SETTINGS_ID };
export interface UnderwritingSettingsTransport {
  load: () => Promise<GetSettingsResponse<PublicUnderwritingSettingsValues>>;
  save: (
    request: SaveSettingsRequest<PublicUnderwritingSettingsValues>,
  ) => Promise<MutateSettingsResponse<PublicUnderwritingSettingsValues>>;
  publish: (request: PublishSettingsRequest) => Promise<MutateSettingsResponse<PublicUnderwritingSettingsValues>>;
  loadMedia?: MediaPickerLoader;
  uploadMedia?: MediaUploader;
  mediaCategories?: readonly MediaCategoryDefinition[];
  defaultUploadCategory?: string;
  canUploadCategory?: (category: string) => boolean;
}

const schema = currentCmsSettingsSchemaFor(PUBLIC_UNDERWRITING_SETTINGS_ID)!;
const EMPTY: PublicUnderwritingSettingsValues = { label: DEFAULT_UNDERWRITING_LABEL, items: [] };
const SPOT_LABELS: Record<UnderwritingSpot, string> = { banner: "Premium banner", rail: "Standard right rail display" };
const SITE_LABELS: Record<UnderwritingSite, string> = { njpbs: "NJ PBS", spotlight: "NJ Spotlight News" };
const DATE_FIELDS: Record<"startsAt" | "endsAt", EditorField> = {
  startsAt: { key: "startsAt", label: "Start date and time", help: "Eastern Time.", kind: "datetime", required: true },
  endsAt: {
    key: "endsAt",
    label: "End date and time",
    help: "Eastern Time. The spot is empty from this moment.",
    kind: "datetime",
    required: true,
  },
};
const creativeField = (size: UnderwritingCreativeSize, required: boolean): EditorField => {
  const { width, height } = UNDERWRITING_CREATIVE_SIZES[size];
  return {
    key: size,
    label: required ? `${width}x${height} image` : `${width}x${height} phone image (optional)`,
    help: `Upload ${width}x${height} or ${width * 2}x${height * 2} pixels.`,
    kind: "asset",
    required,
  };
};

type Ready = {
  version: number | null;
  values: PublicUnderwritingSettingsValues;
  published?: PublicUnderwritingSettingsValues;
};
function readyFromResponse(response: GetSettingsResponse<PublicUnderwritingSettingsValues>): Ready {
  if (response.id !== PUBLIC_UNDERWRITING_SETTINGS_ID) throw new Error("The underwriting settings could not be read.");
  if (!response.found) return { version: null, values: structuredClone(EMPTY) };
  const data = response.settings;
  if (
    data.schemaVersion !== 1 ||
    !Number.isSafeInteger(data.version) ||
    data.version < 1 ||
    validateCmsSettingsValues(schema, data.values)
  ) {
    throw new Error("The saved underwriting settings are invalid.");
  }
  const published = data.published
    ? projectPublishedCmsSettings({ documentId: PUBLIC_UNDERWRITING_SETTINGS_ID, document: data })
    : null;
  return {
    version: data.version,
    values: structuredClone(data.values),
    ...(published ? { published: published.values as unknown as PublicUnderwritingSettingsValues } : {}),
  };
}
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const toggle = <T,>(values: readonly T[], value: T) =>
  values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
const tagsText = (tags: readonly string[]) => tags.join(", ");
const parseTags = (text: string) =>
  text
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);

export function UnderwritingSettings({
  load,
  save,
  publish,
  loadMedia,
  uploadMedia,
  mediaCategories,
  defaultUploadCategory,
  canUploadCategory,
}: UnderwritingSettingsTransport) {
  const [ready, setReady] = useState<Ready>();
  const [draft, setDraft] = useState<PublicUnderwritingSettingsValues>(EMPTY);
  const [tagDraft, setTagDraft] = useState("");
  const [dateErrors, setDateErrors] = useState<Partial<Record<"startsAt" | "endsAt", string>>>({});
  const [selectedId, setSelectedId] = useState<string>();
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<"save" | "publish" | null>(null);
  const [message, setMessage] = useState<string>();
  const [messageTone, setMessageTone] = useState<"success" | "error">("success");
  const [conflict, setConflict] = useState(false);
  const advertiserInputId = useId();
  const focusNew = useRef(false);
  const { publication, observe, retry, retrying, refresh, needsRefresh } = useSettingsPublication(
    load,
    (sourceVersion) => publish({ id: PUBLIC_UNDERWRITING_SETTINGS_ID, baseVersion: sourceVersion }),
  );
  useEffect(() => {
    let current = true;
    setLoadError(false);
    setReady(undefined);
    void load()
      .then((response) => {
        const next = readyFromResponse(response);
        if (!current) return;
        setReady(next);
        setDraft(next.values);
        setSelectedId(next.values.items[0]?.id);
        setConflict(false);
        setMessage(undefined);
        // Reloading may keep the selected id, so the tag text follows the loaded booking here.
        setTagDraft(tagsText(next.values.items[0]?.excludedTags ?? []));
        setDateErrors({});
        observe(response.found ? response.publication : undefined);
      })
      .catch(() => {
        if (current) setLoadError(true);
      });
    return () => {
      current = false;
    };
  }, [load, attempt, observe]);
  useEffect(() => {
    if (focusNew.current) {
      focusNew.current = false;
      document.getElementById(advertiserInputId)?.focus();
    }
  }, [selectedId, advertiserInputId]);
  const selected = draft.items.find((item) => item.id === selectedId);
  useEffect(() => {
    setTagDraft(tagsText(selected?.excludedTags ?? []));
    setDateErrors({});
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps
  const error = dateErrors.startsAt ?? dateErrors.endsAt ?? validateCmsSettingsValues(schema, draft);
  const dirty = Boolean(ready && !same(draft, ready.values));
  // Unfinished date text lives only in its control, so it counts as unsaved work.
  const dateDraft = Boolean(dateErrors.startsAt || dateErrors.endsAt);
  useSettingsDirty(dirty || dateDraft, pending !== null || retrying);
  function edit(patch: Partial<UnderwritingItem>) {
    setDraft((current) => ({
      ...current,
      items: current.items.map((item) => (item.id === selectedId ? { ...item, ...patch } : item)),
    }));
    setMessage(undefined);
  }
  /** An empty optional setting is absent, not an empty string. */
  function setOptional(key: "labelHref" | "contact", value: string) {
    setDraft((current) => {
      const next = { ...current };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
    setMessage(undefined);
  }
  function add() {
    const id = `booking-${crypto.randomUUID().slice(0, 8)}`;
    const start = new Date();
    start.setUTCMinutes(0, 0, 0);
    const end = new Date(start);
    end.setUTCMonth(end.getUTCMonth() + 3);
    const item: UnderwritingItem = {
      id,
      advertiser: "New advertiser",
      href: "https://",
      spots: ["banner", "rail"],
      sites: ["njpbs"],
      startsAt: start.toISOString(),
      endsAt: end.toISOString(),
      paused: false,
      excludedTags: [],
      creatives: {},
    };
    setDraft((current) => ({ ...current, items: [...current.items, item] }));
    setSelectedId(id);
    focusNew.current = true;
    setMessage(undefined);
  }
  function remove() {
    setDraft((current) => ({ ...current, items: current.items.filter((item) => item.id !== selectedId) }));
    setSelectedId(draft.items.find((item) => item.id !== selectedId)?.id);
    setMessage(undefined);
  }
  function setCreative(size: UnderwritingCreativeSize, patch: { assetId?: string; alt?: string }) {
    if (!selected) return;
    const current = selected.creatives[size] ?? { assetId: "", alt: "" };
    const next = { ...current, ...patch };
    const creatives = { ...selected.creatives };
    if (next.assetId) creatives[size] = next;
    else delete creatives[size];
    edit({ creatives });
  }
  async function saveDraft(event: FormEvent) {
    event.preventDefault();
    if (!ready || pending || error || conflict) return;
    setPending("save");
    setMessage(undefined);
    try {
      const response = await save({
        id: PUBLIC_UNDERWRITING_SETTINGS_ID,
        values: draft,
        ...(ready.version === null ? { createOnly: true as const } : { baseVersion: ready.version }),
      });
      const next = readyFromResponse({ ...response, found: true });
      setReady(next);
      setDraft(next.values);
      setMessageTone("success");
      setMessage("Underwriting draft saved.");
    } catch (cause) {
      setMessageTone("error");
      setConflict(isConflictError(cause));
      setMessage(cause instanceof Error ? cause.message : "Underwriting could not be saved. Your draft is still here.");
    } finally {
      setPending(null);
    }
  }
  async function publishSaved() {
    if (!ready?.version || pending || dirty || error || conflict) return;
    setPending("publish");
    setMessage(undefined);
    try {
      const response = await publish({ id: PUBLIC_UNDERWRITING_SETTINGS_ID, baseVersion: ready.version });
      const next = readyFromResponse({ ...response, found: true });
      if (!response.publication || !next.published) throw new Error("The settings publication receipt is missing.");
      setReady(next);
      setDraft(next.values);
      observe(response.publication);
    } catch (cause) {
      setMessageTone("error");
      setConflict(isConflictError(cause) && !settingsPublicationRefusalMessage(cause));
      setMessage(
        settingsPublicationRefusalMessage(cause) ??
          (cause instanceof Error ? cause.message : "Underwriting could not be published. Your draft is still here."),
      );
    } finally {
      setPending(null);
    }
  }
  if (loadError)
    return (
      <InlineMessage tone="error" title="Underwriting could not be loaded">
        <Button onClick={() => setAttempt((value) => value + 1)}>Reload underwriting</Button>
      </InlineMessage>
    );
  if (!ready) return <LoadingIndicator label="Loading underwriting" />;
  const required = new Set<UnderwritingCreativeSize>(
    selected?.spots.flatMap((spot) => UNDERWRITING_SPOT_CREATIVES[spot]) ?? [],
  );
  const sizes = [...required, ...(selected?.spots.flatMap((spot) => UNDERWRITING_OPTIONAL_CREATIVES[spot]) ?? [])];
  return (
    <Panel
      className="admin-settings-panel settings-public-panel coverage-labels-settings"
      aria-labelledby="underwriting-heading"
    >
      <div className="panel-heading">
        <div>
          <h2 id="underwriting-heading">Underwriting</h2>
          <p>
            Website display: book the premium banner and the standard right rail on stories and the home page. One
            booking can hold each spot on each site at a time. Each spot takes one image for the whole flight.
          </p>
          {draft.contact ? <p>Questions: {draft.contact}</p> : null}
        </div>
      </div>
      <form className="admin-settings-form settings-section-layout" onSubmit={saveDraft}>
        <div className="settings-section-fields">
          <label className="editor-field">
            Label shown above each spot
            <TextInput
              required
              maxLength={40}
              disabled={pending !== null}
              value={draft.label}
              onChange={(event) => {
                setDraft((current) => ({ ...current, label: event.target.value }));
                setMessage(undefined);
              }}
            />
          </label>
          <label className="editor-field">
            Label link (optional)
            <TextInput
              type="text"
              maxLength={2048}
              disabled={pending !== null}
              value={draft.labelHref ?? ""}
              placeholder="/sponsorship/"
              onChange={(event) => setOptional("labelHref", event.target.value)}
            />
          </label>
          <p className="editor-field-help">
            A page that explains underwriting. Use a path such as /sponsorship/ or an https address.
          </p>
          <label className="editor-field">
            Contact for questions (optional)
            <TextInput
              maxLength={120}
              disabled={pending !== null}
              value={draft.contact ?? ""}
              onChange={(event) => setOptional("contact", event.target.value)}
            />
          </label>
          <div className="coverage-labels-settings__layout">
            <div>
              <div className="coverage-labels-settings__list-heading">
                <h3>Bookings</h3>
                <ActionControl
                  action="add-item"
                  accessibleName="Add underwriting booking"
                  disabled={pending !== null || dateDraft || draft.items.length >= MAX_UNDERWRITING_ITEMS}
                  onClick={add}
                />
              </div>
              {draft.items.length ? (
                <ul className="coverage-labels-settings__list">
                  {draft.items.map((item) => (
                    <li key={item.id}>
                      <Button
                        aria-pressed={item.id === selectedId}
                        disabled={dateDraft && item.id !== selectedId}
                        onClick={() => setSelectedId(item.id)}
                      >
                        {item.advertiser || "Untitled booking"}
                        {item.paused ? " (paused)" : ""}
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No bookings yet. Add the first booking.</p>
              )}
            </div>
            {selected ? (
              <fieldset className="coverage-labels-settings__fields" disabled={pending !== null}>
                <legend>Edit booking</legend>
                <label className="editor-field">
                  Advertiser
                  <TextInput
                    id={advertiserInputId}
                    required
                    maxLength={120}
                    value={selected.advertiser}
                    onChange={(event) => edit({ advertiser: event.target.value })}
                  />
                </label>
                <label className="editor-field">
                  Link
                  <TextInput
                    required
                    type="url"
                    maxLength={2048}
                    value={selected.href}
                    onChange={(event) => edit({ href: event.target.value })}
                    placeholder="https://example.org/"
                  />
                </label>
                <fieldset className="coverage-labels-settings__fields">
                  <legend>Spots</legend>
                  {(Object.keys(SPOT_LABELS) as UnderwritingSpot[]).map((spot) => (
                    <label key={spot}>
                      <input
                        type="checkbox"
                        checked={selected.spots.includes(spot)}
                        onChange={() => edit({ spots: toggle(selected.spots, spot) })}
                      />{" "}
                      {SPOT_LABELS[spot]}
                    </label>
                  ))}
                </fieldset>
                <fieldset className="coverage-labels-settings__fields">
                  <legend>Sites</legend>
                  {(Object.keys(SITE_LABELS) as UnderwritingSite[]).map((site) => (
                    <label key={site}>
                      <input
                        type="checkbox"
                        checked={selected.sites.includes(site)}
                        onChange={() => edit({ sites: toggle(selected.sites, site) })}
                      />{" "}
                      {SITE_LABELS[site]}
                    </label>
                  ))}
                </fieldset>
                {(["startsAt", "endsAt"] as const).map((key) => (
                  <FieldRenderer
                    key={`${selected.id}-${key}`}
                    field={DATE_FIELDS[key]}
                    fieldId={`underwriting-${key}`}
                    value={selected[key]}
                    onChange={(value) => edit({ [key]: typeof value === "string" ? value : "" })}
                    onDraftError={(message) =>
                      setDateErrors((current) => {
                        const next = { ...current };
                        if (message) next[key] = message;
                        else delete next[key];
                        return next;
                      })
                    }
                  />
                ))}
                <label className="editor-field">
                  Keep off stories tagged
                  <TextInput
                    value={tagDraft}
                    onChange={(event) => {
                      setTagDraft(event.target.value);
                      edit({ excludedTags: parseTags(event.target.value) });
                    }}
                    placeholder="NJEA, Education"
                  />
                </label>
                <p className="editor-field-help">
                  Separate tags with commas. A story with any of these tags never shows this booking.
                </p>
                {sizes.map((size) => (
                  <div key={`${selected.id}-${size}`}>
                    <FieldRenderer
                      field={creativeField(size, required.has(size))}
                      fieldId={`underwriting-${size}`}
                      value={selected.creatives[size]?.assetId ?? ""}
                      onChange={(value) => setCreative(size, { assetId: typeof value === "string" ? value : "" })}
                      loadMedia={loadMedia}
                      mediaPickerUnavailable={!loadMedia}
                      uploadMedia={uploadMedia}
                      mediaCategories={mediaCategories}
                      defaultUploadCategory={defaultUploadCategory}
                      canUploadCategory={canUploadCategory}
                    />
                    {selected.creatives[size] ? (
                      <label className="editor-field">
                        Alternative text
                        <TextInput
                          required
                          maxLength={250}
                          value={selected.creatives[size]!.alt}
                          onChange={(event) => setCreative(size, { alt: event.target.value })}
                        />
                      </label>
                    ) : null}
                  </div>
                ))}
                <label>
                  <input
                    type="checkbox"
                    checked={selected.paused}
                    onChange={() => edit({ paused: !selected.paused })}
                  />{" "}
                  Pause this booking
                </label>
                <Button onClick={remove}>Remove booking</Button>
              </fieldset>
            ) : null}
          </div>
          {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
          {message ? <InlineMessage tone={conflict ? "warning" : messageTone}>{message}</InlineMessage> : null}
          {conflict ? (
            <div>
              <p>Your local changes are still here. Reloading replaces them with the saved bookings.</p>
              <Button onClick={() => setAttempt((value) => value + 1)}>Reload saved bookings</Button>
            </div>
          ) : null}
        </div>
        <SettingsInspector label="Underwriting publication">
          <SettingsPublicationStatus
            publication={publication}
            retry={retry}
            retrying={retrying}
            refresh={refresh}
            needsRefresh={needsRefresh}
            disabled={pending !== null}
          />
        </SettingsInspector>
        <div className="settings-section-actions">
          <p className="admin-settings-save-note">
            Save draft keeps changes private. Publish updates the public site. Pausing or removing a booking takes
            effect when you publish.
          </p>
          <div className="admin-settings-actions">
            <AsyncActionButton
              type="submit"
              label="Save draft"
              pendingLabel="Saving draft…"
              pending={pending === "save"}
              disabled={pending !== null || Boolean(error) || conflict || (!dirty && ready.version !== null)}
            />
            <AsyncActionButton
              label="Publish"
              pendingLabel="Publishing…"
              pending={pending === "publish"}
              disabled={
                pending !== null ||
                dirty ||
                Boolean(error) ||
                conflict ||
                ready.version === null ||
                same(ready.values, ready.published)
              }
              onClick={publishSaved}
            />
          </div>
        </div>
      </form>
    </Panel>
  );
}
