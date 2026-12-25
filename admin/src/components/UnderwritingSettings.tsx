import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  DEFAULT_UNDERWRITING_LABEL,
  PUBLIC_UNDERWRITING_SETTINGS_ID,
  currentCmsSettingsSchemaFor,
  projectPublishedCmsSettings,
  validateCmsSettingsValues,
} from "../../../packages/content-core/src/cms-settings";
import {
  MAX_UNDERWRITING_CREDIT_BYTES,
  MAX_UNDERWRITING_IN_ARTICLE_PARAGRAPH,
  MAX_UNDERWRITING_ITEMS,
  MAX_UNDERWRITING_LABEL_BYTES,
  UNDERWRITING_CREATIVE_SIZES,
  UNDERWRITING_OPTIONAL_CREATIVES,
  underwritingAfterParagraph,
  underwritingSpotCreatives,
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
import { EditorFrameHeader } from "./EditorFrameHeader";
import type { MediaChooserLoader } from "./media/MediaChooserDialog";
import { SettingsPublicationStatus } from "./SettingsPublicationStatus";
import { SettingsVersions } from "./SettingsVersions";
import { ActionControl } from "./ui/ActionControl";
import { Icon, type IconName } from "./ui/Icon";
import { AsyncActionButton, Button, InlineMessage, Panel, TextInput } from "./ui/Primitives";
import { LoadingIndicator } from "./ui/LoadingIndicator";
import { LoadSavedVersion } from "./LoadSavedVersion";
import { SettingsActions, SettingsInspector, useSettingsDirty } from "./SettingsWorkspace";
import "./CoverageLabelsSettings.css";
import "./UnderwritingSettings.css";

export { PUBLIC_UNDERWRITING_SETTINGS_ID };
export interface UnderwritingSettingsTransport {
  load: () => Promise<GetSettingsResponse<PublicUnderwritingSettingsValues>>;
  save: (
    request: SaveSettingsRequest<PublicUnderwritingSettingsValues>,
  ) => Promise<MutateSettingsResponse<PublicUnderwritingSettingsValues>>;
  publish: (request: PublishSettingsRequest) => Promise<MutateSettingsResponse<PublicUnderwritingSettingsValues>>;
  loadMedia?: MediaChooserLoader;
  mediaCategories?: readonly MediaCategoryDefinition[];
}

const schema = currentCmsSettingsSchemaFor(PUBLIC_UNDERWRITING_SETTINGS_ID)!;
const EMPTY: PublicUnderwritingSettingsValues = { label: DEFAULT_UNDERWRITING_LABEL, items: [] };
const SPOTS: Record<UnderwritingSpot, { label: string; icon: IconName }> = {
  banner: { label: "Premium banner", icon: "maximize" },
  rail: { label: "Right rail", icon: "panel-right" },
  "in-article": { label: "In-article", icon: "content" },
};
const SITE_LABELS: Record<UnderwritingSite, string> = { njpbs: "NJ PBS", spotlight: "NJ Spotlight News" };
const SIZE_NAMES: Record<UnderwritingCreativeSize, string> = {
  rectangle: "Rectangle",
  billboard: "Billboard",
  mobile: "Phone banner",
};
const bytes = (value: string) => new TextEncoder().encode(value).length;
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

/** A new in-article size drops the images no spot of the booking shows any more. */
function withInArticleSize(item: UnderwritingItem, size: UnderwritingCreativeSize): Partial<UnderwritingItem> {
  const next = { ...item, inArticleSize: size };
  const used = new Set(
    next.spots.flatMap((spot) => [...underwritingSpotCreatives(next, spot), ...UNDERWRITING_OPTIONAL_CREATIVES[spot]]),
  );
  const creatives = Object.fromEntries(
    Object.entries(item.creatives).filter(([key]) => used.has(key as UnderwritingCreativeSize)),
  );
  return { inArticleSize: size, creatives };
}

export function UnderwritingSettings({
  load,
  save,
  publish,
  loadMedia,
  mediaCategories,
}: UnderwritingSettingsTransport) {
  const [ready, setReady] = useState<Ready>();
  const [draft, setDraft] = useState<PublicUnderwritingSettingsValues>(EMPTY);
  const [tagDraft, setTagDraft] = useState("");
  // A new number mounts the date fields again, which drops half-typed text they hold.
  const [dateFields, setDateFields] = useState(0);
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
  /** An empty optional booking field is absent, so the site-wide default applies. */
  function setBookingOptional<K extends "label" | "credit" | "inArticleAfterParagraph">(
    key: K,
    value: UnderwritingItem[K] | "",
  ) {
    setDraft((current) => ({
      ...current,
      items: current.items.map((item) => {
        if (item.id !== selectedId) return item;
        if (value !== "" && value !== undefined) return { ...item, [key]: value };
        const next: Partial<UnderwritingItem> = { ...item };
        delete next[key];
        return next as UnderwritingItem;
      }),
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
    selected?.spots.flatMap((spot) => underwritingSpotCreatives(selected, spot)) ?? [],
  );
  const sizes = [
    ...new Set([...required, ...(selected?.spots.flatMap((spot) => UNDERWRITING_OPTIONAL_CREATIVES[spot]) ?? [])]),
  ];
  const inArticleSize = selected?.inArticleSize ?? "rectangle";
  return (
    <Panel
      className="admin-settings-panel settings-public-panel coverage-labels-settings"
      aria-labelledby="underwriting-heading"
    >
      <div className="panel-heading">
        <div>
          <h2 id="underwriting-heading">Underwriting</h2>
          <p>
            Website display: book the premium banner, the right rail, and the in-article spot on NJ PBS and NJ Spotlight
            News. One booking can hold each spot on each site at a time. Each spot takes one image for the whole flight.
            Every spot names the sponsor under the label; the in-article spot and the rail also show the credit line.
            Monthly delivery counts and CSV exports are in Analytics under Underwriting.
          </p>
          {draft.contact ? <p>Questions: {draft.contact}</p> : null}
        </div>
      </div>
      <form className="admin-settings-form settings-section-layout" onSubmit={saveDraft}>
        <div className="settings-section-fields">
          <label className="editor-field">
            Default label
            <TextInput
              required
              maxLength={MAX_UNDERWRITING_LABEL_BYTES}
              placeholder={DEFAULT_UNDERWRITING_LABEL}
              disabled={pending !== null}
              value={draft.label}
              onChange={(event) => {
                setDraft((current) => ({ ...current, label: event.target.value }));
                setMessage(undefined);
              }}
            />
          </label>
          <p className="editor-field-help">
            Shown over the sponsor&apos;s name on every spot, unless a booking sets its own. Plain text, at most{" "}
            {MAX_UNDERWRITING_LABEL_BYTES} characters.
          </p>
          <label className="editor-field">
            Explainer page (optional)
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
            Each spot links to it as &ldquo;About our sponsors&rdquo;. Use a path such as /sponsorship/ or an https
            address.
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
            <div className={selected ? undefined : "underwriting-settings__no-booking"}>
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
                <label className="editor-field">
                  Label (optional)
                  <TextInput
                    maxLength={MAX_UNDERWRITING_LABEL_BYTES}
                    value={selected.label ?? ""}
                    placeholder={draft.label || DEFAULT_UNDERWRITING_LABEL}
                    onChange={(event) => setBookingOptional("label", event.target.value)}
                  />
                </label>
                <p className="editor-field-help">Leave empty to use the default label.</p>
                <label className="editor-field">
                  Credit line (optional)
                  <TextInput
                    maxLength={MAX_UNDERWRITING_CREDIT_BYTES}
                    value={selected.credit ?? ""}
                    placeholder="NJEA, representing 200,000 New Jersey educators."
                    onChange={(event) => setBookingOptional("credit", event.target.value)}
                  />
                </label>
                <p className="editor-field-help underwriting-settings__count" aria-live="polite">
                  One plain-text line under the sponsor&apos;s name, in the style of an on-air credit.{" "}
                  {bytes(selected.credit ?? "")}/{MAX_UNDERWRITING_CREDIT_BYTES}
                </p>
                <fieldset className="coverage-labels-settings__fields">
                  <legend>Spots</legend>
                  <div className="underwriting-settings__spots">
                    {(Object.keys(SPOTS) as UnderwritingSpot[]).map((spot) => (
                      <label key={spot} className="underwriting-settings__spot">
                        <input
                          type="checkbox"
                          checked={selected.spots.includes(spot)}
                          onChange={() => edit({ spots: toggle(selected.spots, spot) })}
                        />
                        <Icon name={SPOTS[spot].icon} />
                        <span>{SPOTS[spot].label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                {selected.spots.includes("in-article") ? (
                  <InArticlePlacement
                    idBase={advertiserInputId}
                    size={inArticleSize}
                    afterParagraph={selected.inArticleAfterParagraph}
                    onSize={(size) => edit(withInArticleSize(selected, size))}
                    onAfterParagraph={(value) => setBookingOptional("inArticleAfterParagraph", value)}
                  />
                ) : null}
                <UnderwritingPreview
                  label={selected.label ?? draft.label}
                  advertiser={selected.advertiser}
                  credit={selected.credit}
                  size={inArticleSize}
                  explainer={Boolean(draft.labelHref)}
                />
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
                    key={`${selected.id}-${key}-${dateFields}`}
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
                      mediaCategories={mediaCategories}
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
                <div className="underwriting-settings__booking-actions">
                  <label className="underwriting-settings__spot">
                    <input
                      type="checkbox"
                      checked={selected.paused}
                      onChange={() => edit({ paused: !selected.paused })}
                    />
                    <Icon name="pause" />
                    <span>Pause this booking</span>
                  </label>
                  <ActionControl
                    action="table-remove-row"
                    accessibleName="Remove booking"
                    label="Remove booking"
                    presentation="icons"
                    onClick={remove}
                  />
                </div>
              </fieldset>
            ) : null}
          </div>
          {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
          {message ? <InlineMessage tone={conflict ? "warning" : messageTone}>{message}</InlineMessage> : null}
          {conflict ? (
            <div>
              <p>Your local changes are still here. Reloading replaces them with the saved bookings.</p>
              <LoadSavedVersion
                unsaved={dirty || dateDraft}
                draft={draft}
                saved={ready.values}
                onLoad={() => setAttempt((value) => value + 1)}
              >
                Reload saved bookings
              </LoadSavedVersion>
            </div>
          ) : null}
        </div>
        <SettingsInspector label="Underwriting publication">
          <EditorFrameHeader scope="panel" title="Publication" />
          <dl className="public-banner-status" aria-label="Underwriting status">
            <div>
              <dt>Edit state</dt>
              <dd>{dirty || dateDraft ? "Unsaved changes" : "No unsaved changes"}</dd>
            </div>
            <div>
              <dt>Saved draft</dt>
              <dd>{ready.version === null ? "Draft not saved" : `Saved draft version ${ready.version}`}</dd>
            </div>
            <div>
              <dt>Published</dt>
              <dd>{ready.published ? "Published" : "Not published"}</dd>
            </div>
          </dl>
          <SettingsVersions
            settingsId={PUBLIC_UNDERWRITING_SETTINGS_ID}
            savedVersion={ready.version}
            draft={draft}
            saved={ready.values}
            dirty={dirty || dateDraft}
            disabled={pending !== null}
            toDraft={(values) => values}
            onReplace={(next) => {
              setDraft(next);
              setSelectedId(next.items[0]?.id);
              setTagDraft(tagsText(next.items[0]?.excludedTags ?? []));
              setDateErrors({});
              setDateFields((current) => current + 1);
              setMessage(undefined);
            }}
          />
          <SettingsPublicationStatus
            publication={publication}
            retry={retry}
            retrying={retrying}
            refresh={refresh}
            needsRefresh={needsRefresh}
            disabled={pending !== null}
          />
        </SettingsInspector>
        <SettingsActions>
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
        </SettingsActions>
      </form>
    </Panel>
  );
}

/** Ratio-true outline of one creative size, for the size picker. */
function SizeShape({ width, height }: { width: number; height: number }) {
  const ratio = width / height;
  const w = Math.min(38, ratio * 14);
  const h = Math.min(14, 38 / ratio);
  return (
    <svg
      className="underwriting-settings__shape"
      viewBox="0 0 40 24"
      width="40"
      height="24"
      aria-hidden="true"
      focusable="false"
    >
      <rect x={(40 - w) / 2} y={(24 - h) / 2} width={w} height={h} rx="1.5" />
    </svg>
  );
}

/** The in-article image size and the paragraph the module follows. */
function InArticlePlacement({
  idBase,
  size: current,
  afterParagraph,
  onSize,
  onAfterParagraph,
}: {
  idBase: string;
  size: UnderwritingCreativeSize;
  afterParagraph?: number;
  onSize: (size: UnderwritingCreativeSize) => void;
  onAfterParagraph: (value: number | "") => void;
}) {
  return (
    <fieldset className="coverage-labels-settings__fields">
      <legend>In-article spot</legend>
      <div className="underwriting-settings__size">
        <span className="underwriting-settings__size-label" id={`${idBase}-size`}>
          Image size
        </span>
        <div className="underwriting-settings__sizes" role="radiogroup" aria-labelledby={`${idBase}-size`}>
          {(Object.keys(UNDERWRITING_CREATIVE_SIZES) as UnderwritingCreativeSize[]).map((size) => {
            const { width, height } = UNDERWRITING_CREATIVE_SIZES[size];
            return (
              <label className="underwriting-settings__size-option" key={size}>
                <input
                  className="underwriting-settings__size-input"
                  type="radio"
                  name={`${idBase}-size`}
                  value={size}
                  checked={current === size}
                  onChange={() => onSize(size)}
                />
                <span className="underwriting-settings__size-face">
                  <SizeShape width={width} height={height} />
                  <span>
                    {SIZE_NAMES[size]} {width}×{height}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </div>
      <label className="editor-field underwriting-settings__paragraph">
        After paragraph
        <TextInput
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_UNDERWRITING_IN_ARTICLE_PARAGRAPH}
          step={1}
          value={afterParagraph ?? ""}
          placeholder={String(underwritingAfterParagraph({}))}
          onChange={(event) => onAfterParagraph(event.target.value === "" ? "" : Number(event.target.value))}
        />
      </label>
      <p className="editor-field-help">
        Stories shorter than this show no in-article spot. The same booking stays out of the rail on any story that
        shows it in-article.
      </p>
    </fieldset>
  );
}

/**
 * The in-article module as readers see it, in the site's light and dark
 * themes. The creative is drawn as its shape; the chosen image shows above.
 */
function UnderwritingPreview({
  label,
  advertiser,
  credit,
  size,
  explainer,
}: {
  label: string;
  advertiser: string;
  credit?: string;
  size: UnderwritingCreativeSize;
  explainer: boolean;
}) {
  const { width, height } = UNDERWRITING_CREATIVE_SIZES[size];
  return (
    <section className="underwriting-settings__preview">
      <h4>
        <Icon name="eye" /> In-article preview
      </h4>
      <div className="coverage-labels-settings__previews">
        {(["light", "dark"] as const).map((theme) => (
          <div
            key={theme}
            className={`underwriting-preview underwriting-preview--${theme} underwriting-preview--${size}`}
            aria-hidden="true"
          >
            <span className="underwriting-preview__theme">{theme === "light" ? "Light site" : "Dark site"}</span>
            <div className="underwriting-preview__plate">
              <div className="underwriting-preview__art" style={{ aspectRatio: `${width} / ${height}` }}>
                {width}×{height}
              </div>
              <div className="underwriting-preview__copy">
                <span className="underwriting-preview__label">{label}</span>
                <strong className="underwriting-preview__sponsor">{advertiser}</strong>
                {credit ? <span className="underwriting-preview__credit">{credit}</span> : null}
                {explainer ? <span className="underwriting-preview__about">About our sponsors</span> : null}
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
