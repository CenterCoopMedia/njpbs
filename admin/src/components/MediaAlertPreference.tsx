import { useEffect, useState } from "react";
import { saveMediaAlertEmail } from "../lib/media-feedback";
import { InlineMessage, Panel } from "./ui/Primitives";
import { useSuccessNotice } from "./ui/SuccessNoticeRegion";

type Profile = { preferences?: { mediaAlerts?: { email?: unknown } | null } | null } | null | undefined;

/** Turns email about media alerts on or off for this account. It is off until the person turns it on. */
export function MediaAlertPreference({ profile, getIdToken }: { profile: unknown; getIdToken: () => Promise<string> }) {
  const successNotice = useSuccessNotice();
  const stored = (profile as Profile)?.preferences?.mediaAlerts?.email === true;
  // The choice shows at once while it is saved. After that, the live profile is the only source.
  const [requested, setRequested] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!saving) setRequested(null);
  }, [stored, saving]);

  async function choose(value: boolean) {
    if (saving) return;
    setRequested(value);
    setFailed(false);
    setSaving(true);
    try {
      await saveMediaAlertEmail(await getIdToken(), value);
      successNotice.show(value ? "Alert email turned on." : "Alert email turned off.");
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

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
      <label className="control-presentation-option" data-selected={(requested ?? stored) ? "true" : "false"}>
        <input
          aria-describedby="media-alert-email-description"
          aria-disabled={saving}
          aria-labelledby="media-alert-email-label"
          checked={requested ?? stored}
          onChange={(event) => void choose(event.target.checked)}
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
      {failed ? (
        <InlineMessage tone="error">Your alert email choice could not be stored. Try again.</InlineMessage>
      ) : null}
    </Panel>
  );
}
