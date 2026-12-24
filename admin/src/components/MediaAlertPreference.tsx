import { useEffect, useRef, useState } from "react";
import { saveMediaAlertEmail, saveMediaAlertEmailSkip, type MediaAlertEmailKind } from "../lib/media-feedback";
import { Checkbox } from "./ui/Checkbox";
import { InlineMessage, Panel } from "./ui/Primitives";
import { useSuccessNotice } from "./ui/SuccessNoticeRegion";
import "./MediaAlertPreference.css";

type Profile =
  { preferences?: { mediaAlerts?: { email?: unknown; emailSkip?: unknown } | null } | null } | null | undefined;

const KINDS: readonly { kind: MediaAlertEmailKind; label: string }[] = [
  { kind: "assignment", label: "Assigns you a comment" },
  { kind: "mention", label: "Mentions you" },
  { kind: "reply", label: "Replies in your thread" },
  { kind: "resolved", label: "Marks your thread resolved or open again" },
  { kind: "collection_shared", label: "Shares a collection with you" },
];

/** The kinds in one fixed order, so two equal choices compare as equal. */
const kindsWhere = (test: (kind: MediaAlertEmailKind) => boolean) => KINDS.map(({ kind }) => kind).filter(test);

/**
 * A choice that shows at once and is saved behind it. A change made during a save is saved after it,
 * so quick clicks are never lost. The choice stands until the live profile holds it; a refused save
 * returns to what the profile holds.
 */
function useSavedChoice<Value>(stored: Value, save: (value: Value) => Promise<void>) {
  const [wanted, setWanted] = useState<{ value: Value } | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(stored);
  const saving = useRef(false);
  const arrived = wanted !== null && JSON.stringify(wanted.value) === JSON.stringify(stored);
  useEffect(() => {
    if (arrived) setWanted(null);
  }, [arrived]);

  async function choose(value: Value) {
    latest.current = value;
    setWanted({ value });
    setFailed(false);
    if (saving.current) return;
    saving.current = true;
    try {
      let sent: Value;
      do {
        sent = latest.current;
        await save(sent);
      } while (sent !== latest.current);
    } catch {
      setWanted(null);
      setFailed(true);
    } finally {
      saving.current = false;
    }
  }
  return { value: wanted ? wanted.value : stored, choose, failed };
}

/**
 * Email about media alerts for this account. It is off until the person turns it on, and then covers
 * every kind. The kinds show only while email is on.
 */
export function MediaAlertPreference({ profile, getIdToken }: { profile: unknown; getIdToken: () => Promise<string> }) {
  const successNotice = useSuccessNotice();
  const stored = (profile as Profile)?.preferences?.mediaAlerts;
  const storedSkip = Array.isArray(stored?.emailSkip) ? stored.emailSkip : [];
  const email = useSavedChoice(stored?.email === true, async (value) => {
    await saveMediaAlertEmail(await getIdToken(), value);
    successNotice.show(value ? "Alert email turned on." : "Alert email turned off.");
  });
  const skip = useSavedChoice(
    kindsWhere((kind) => storedSkip.includes(kind)),
    async (value) => {
      await saveMediaAlertEmailSkip(await getIdToken(), value);
      successNotice.show("Alert email choice saved.");
    },
  );

  return (
    <Panel className="account-settings-panel" aria-labelledby="media-alert-email-heading">
      <div className="panel-heading">
        <div>
          <h2 id="media-alert-email-heading">Media alerts</h2>
          <p>
            Home shows how many media alerts you have. You can also get an email about comments and shared collections.
          </p>
        </div>
      </div>
      <label className="control-presentation-option" data-selected={email.value ? "true" : "false"}>
        <input
          aria-describedby="media-alert-email-description"
          aria-labelledby="media-alert-email-label"
          checked={email.value}
          onChange={(event) => void email.choose(event.target.checked)}
          type="checkbox"
        />
        <span>
          <strong id="media-alert-email-label">Email me about media alerts</strong>
          <span id="media-alert-email-description">
            Get an email when a colleague assigns you a comment, mentions you, replies in your thread, marks it resolved
            or open again, or shares a collection with you.
          </span>
        </span>
      </label>
      {email.value ? (
        <fieldset className="media-alert-email-kinds">
          <legend>Email me when a colleague</legend>
          {KINDS.map(({ kind, label }) => (
            <Checkbox
              checked={!skip.value.includes(kind)}
              key={kind}
              label={label}
              onChange={(event) => {
                const { checked } = event.target;
                void skip.choose(kindsWhere((entry) => (entry === kind ? !checked : skip.value.includes(entry))));
              }}
            />
          ))}
          {skip.value.length === KINDS.length ? (
            <p role="status">No kind is chosen, so you get no alert email.</p>
          ) : null}
        </fieldset>
      ) : null}
      {email.failed || skip.failed ? (
        <InlineMessage tone="error">Your alert email choice could not be stored. Try again.</InlineMessage>
      ) : null}
    </Panel>
  );
}
