import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ComponentEditorDialog } from "../ComponentEditorDialog";
import { LoadingIndicator } from "../ui/LoadingIndicator";
import { AsyncActionButton, Button, InlineMessage, Select } from "../ui/Primitives";
import { ACCESS_TIER_TEXT } from "../../lib/access-tier-text";
import {
  COLLECTION_PERMISSIONS as PERMISSIONS,
  UNNAMED_STAFF as UNNAMED,
  collectionPermissionLabel,
  isCollectionConflict,
  mutateMediaCollection,
  readMediaCollectionSharing,
  type MediaCollectionGrant,
  type MediaCollectionPermission,
  type MediaCollectionSharing,
  type MediaCollectionSummary,
  type SharingPerson,
} from "../../lib/media-collections";
import { NO_STAFF_CHOICE, StaffPicker, staffLabel, type StaffPerson } from "./StaffPicker";
import "./ShareCollectionDialog.css";

function sharingPerson({ uid, name, accessTier, email }: SharingPerson): StaffPerson {
  const level = accessTier ? ACCESS_TIER_TEXT[accessTier].name : "No access level";
  return { uid, name, detail: email ? `${level}, ${email}` : level };
}

function failureMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** Shows who can open a private collection. Each change saves at once, and the server checks it. */
export function ShareCollectionDialog({
  collection,
  userId,
  getIdToken,
  onSaving,
  onSettled,
  onClose,
}: {
  collection: MediaCollectionSummary;
  userId: string;
  getIdToken: () => Promise<string>;
  onSaving: () => void;
  /** Ends each change: the collection as the server saved it, or null when it did not save. */
  onSettled: (saved: MediaCollectionSummary | null) => void;
  onClose: () => void;
}) {
  const [sharing, setSharing] = useState<MediaCollectionSharing | null>(null);
  const [loadError, setLoadError] = useState("");
  const [person, setPerson] = useState(NO_STAFF_CHOICE);
  const [permission, setPermission] = useState<MediaCollectionPermission>("view");
  /** The account whose access is being saved. */
  const [saving, setSaving] = useState("");
  const [saveError, setSaveError] = useState("");
  const [status, setStatus] = useState("");
  const operation = useRef<{ key: string; requestId: string }>();
  const mounted = useRef(true);
  const peopleRef = useRef<HTMLHeadingElement>(null);
  const formId = useId();
  // The owner is the only account that the server lets give or change the right to share.
  const isOwner = collection.ownerName === undefined;
  const choices = PERMISSIONS.filter((choice) => isOwner || choice.value !== "manage_sharing");

  async function load() {
    setLoadError("");
    try {
      const result = await readMediaCollectionSharing(await getIdToken(), collection.id);
      if (mounted.current) setSharing(result);
      return result;
    } catch (error) {
      if (mounted.current) setLoadError(failureMessage(error, "The people with access could not be loaded."));
      return null;
    }
  }

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
    // The page shows a new dialog for each collection and account.
  }, []);

  /** The most access counts, so access from above can be more than the access given here. */
  function savedMessage(
    uid: string,
    name: string,
    next: MediaCollectionPermission | null,
    inherited: MediaCollectionSharing["inherited"],
  ) {
    const above = inherited.find((grant) => grant.uid === uid);
    const rank = (value?: MediaCollectionPermission | null) => PERMISSIONS.findIndex((item) => item.value === value);
    if (above && rank(above.permission) > rank(next)) {
      return `Saved. ${name} still ${PERMISSIONS[rank(above.permission)].result}, from ${above.from?.name ?? "a collection above this one"}.`;
    }
    return next ? `Saved. ${name} ${PERMISSIONS[rank(next)].result}.` : `Saved. ${name} no longer has access.`;
  }

  async function save(uid: string, name: string, next: MediaCollectionPermission | null) {
    if (!sharing || saving) return;
    const key = JSON.stringify([sharing.version, uid, next]);
    if (operation.current?.key !== key) {
      operation.current = { key, requestId: globalThis.crypto.randomUUID().replaceAll("-", "") };
    }
    const { requestId } = operation.current;
    setSaving(uid);
    setSaveError("");
    setStatus("");
    onSaving();
    let saved: MediaCollectionSummary | null = null;
    try {
      const token = await getIdToken();
      if (!mounted.current) return;
      const result = await mutateMediaCollection(token, {
        action: "set_sharing",
        requestId,
        collectionId: collection.id,
        baseVersion: sharing.version,
        uid,
        permission: next,
      });
      if (!mounted.current) return;
      operation.current = undefined;
      // Someone can change the access above while this window is open.
      const { sharing: direct = [], inherited = [] } = result;
      setSharing({ ...sharing, version: result.collection.version, sharing: direct, inherited });
      setStatus(savedMessage(uid, name, next, inherited));
      // The next person starts at the least access, whatever the last one was given.
      if (person.uid === uid) {
        setPerson(NO_STAFF_CHOICE);
        setPermission("view");
      }
      saved = result.collection;
      // The person's row leaves the list with the button that removed it.
      if (!next) peopleRef.current?.focus();
    } catch (error) {
      if (!mounted.current) return;
      if (isCollectionConflict(error)) {
        operation.current = undefined;
        const grant = (await load())?.sharing.find((entry) => entry.uid === uid);
        if (!mounted.current) return;
        if (person.uid === uid && grant) {
          // A colleague gave this person access first, so the change is now made on the person's row.
          setPerson(NO_STAFF_CHOICE);
          setPermission("view");
          const result = PERMISSIONS.find(({ value }) => value === grant.permission)?.result;
          setSaveError(`Someone else just shared this collection with ${name}, who ${result}. Change it in the list.`);
        } else {
          setSaveError("This collection changed. The current list was reloaded; try the change again.");
        }
      } else {
        setSaveError(failureMessage(error, "The change could not be saved. Try again."));
      }
    } finally {
      if (mounted.current) {
        setSaving("");
        onSettled(saved);
      }
    }
  }

  const shared = new Set(sharing?.sharing.map(({ uid }) => uid));
  const staff = sharing?.staff.map(sharingPerson) ?? [];
  const available = staff.filter(({ uid }) => !shared.has(uid));
  /** The name in messages and control names. It says more only when another person has the same name. */
  const spokenName = (person: StaffPerson) =>
    staff.some(({ uid, name }) => uid !== person.uid && name === person.name) ? staffLabel(person) : person.name;
  const chosen = available.find(({ uid }) => uid === person.uid);
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (chosen) void save(chosen.uid, spokenName(chosen), permission);
  }

  function grantRow(grant: MediaCollectionGrant) {
    const member = staff.find(({ uid }) => uid === grant.uid);
    const shownName = grant.name ?? UNNAMED;
    const name = member && grant.name ? spokenName(member) : shownName;
    const fixed = !isOwner && grant.permission === "manage_sharing";
    return (
      <li key={grant.uid}>
        <span>
          <strong>{grant.uid === userId ? `${shownName} (you)` : shownName}</strong>
          {member ? <small>{member.detail}</small> : null}
          {grant.active ? null : <small>This account is not active.</small>}
        </span>
        {fixed ? (
          <span className="is-fixed">{collectionPermissionLabel(grant.permission)}</span>
        ) : (
          <>
            <Select
              aria-label={`Access for ${name}`}
              value={grant.permission}
              disabled={Boolean(saving) || !grant.active}
              onChange={(event) => void save(grant.uid, name, event.target.value as MediaCollectionPermission)}
            >
              {choices.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </Select>
            <Button
              variant="ghost"
              aria-label={`Remove ${name}`}
              disabled={Boolean(saving)}
              onClick={() => void save(grant.uid, name, null)}
            >
              Remove
            </Button>
          </>
        )}
      </li>
    );
  }

  return (
    <ComponentEditorDialog
      open
      className="share-collection-dialog"
      onClose={onClose}
      closeDisabled={Boolean(saving)}
      closeLabel="Done"
      title={`Share ${collection.name}`}
      description="The people here can also open every collection inside this one. Sharing does not change who can open the files: people see only the files that their account can open."
      footerNote={<span role="status">{saving ? "Saving" : status}</span>}
    >
      {loadError ? (
        <InlineMessage tone="error" title="People with access were not loaded">
          <span>{loadError}</span>
          <Button onClick={() => void load()}>Try again</Button>
        </InlineMessage>
      ) : null}
      {sharing ? (
        <div className="share-collection">
          <form className="share-collection-add" onSubmit={add}>
            <div>
              <label htmlFor={`${formId}-person`}>Staff member</label>
              <StaffPicker
                id={`${formId}-person`}
                people={available}
                choice={person}
                disabled={Boolean(saving) || available.length === 0}
                placeholder={available.length ? "Type a name" : "Everyone has access"}
                onChange={setPerson}
              />
            </div>
            <div>
              <label htmlFor={`${formId}-permission`}>Access</label>
              <Select
                id={`${formId}-permission`}
                value={permission}
                disabled={Boolean(saving)}
                onChange={(event) => setPermission(event.target.value as MediaCollectionPermission)}
              >
                {choices.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </Select>
            </div>
            <AsyncActionButton
              type="submit"
              variant="primary"
              label="Share"
              pending={Boolean(saving) && saving === person.uid}
              pendingLabel="Sharing"
              disabled={!chosen || Boolean(saving)}
            />
          </form>
          {saveError ? (
            <InlineMessage tone="error" title="Access was not changed">
              {saveError}
            </InlineMessage>
          ) : null}
          <div className="share-collection-people">
            <h3 ref={peopleRef} tabIndex={-1}>
              People with access
            </h3>
            <ul>
              <li>
                <strong>{isOwner ? "You" : (sharing.ownerName ?? UNNAMED)}</strong>
                <span className="is-fixed">Owner</span>
              </li>
              {sharing.sharing.map(grantRow)}
            </ul>
          </div>
          {sharing.inherited.length ? (
            <div className="share-collection-people">
              <h3>Access from collections above</h3>
              <p>To change this access, open Share on the collection that gives it.</p>
              <ul>
                {sharing.inherited.map((grant) => (
                  <li key={grant.uid}>
                    <span>
                      <strong>
                        {grant.name ?? UNNAMED}
                        {grant.uid === userId ? " (you)" : ""}
                      </strong>
                      <small>{staff.find(({ uid }) => uid === grant.uid)?.detail}</small>
                      {grant.active ? null : <small>This account is not active.</small>}
                    </span>
                    <span className="is-fixed">
                      {collectionPermissionLabel(grant.permission)}, from{" "}
                      {grant.from?.name ?? "a collection that you cannot open"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : loadError ? null : (
        <LoadingIndicator label="Loading people with access" />
      )}
    </ComponentEditorDialog>
  );
}
