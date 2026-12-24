import { useEffect, useState } from "react";
import { readStaffEmailLevel, saveStaffEmailLevel, type StaffEmailLevel } from "../lib/staff-email-store";
import { InlineMessage, Panel } from "./ui/Primitives";
import { useSuccessNotice } from "./ui/SuccessNoticeRegion";
import "./StaffEmailPreference.css";

const CHOICES: ReadonlyArray<{ level: StaffEmailLevel; label: string; description: string }> = [
  {
    level: "needs_me",
    label: "Only what needs me",
    description: "A colleague waits for you, your story did not go live, or your upload or transcript failed.",
  },
  {
    level: "everything",
    label: "Everything",
    description: "Also finished uploads and transcripts, replies, resolved comments and shared collections.",
  },
  { level: "urgent", label: "Only urgent", description: "Publishing is down, or your story did not go live." },
  { level: "none", label: "None", description: "No email about your work. Home still shows what needs you." },
];

/** What comes by email. A choice is saved at once, and the live profile shows it after that. */
export function StaffEmailPreference({ profile, userId }: { profile: unknown; userId: string }) {
  const successNotice = useSuccessNotice();
  const stored = readStaffEmailLevel(profile);
  const [requested, setRequested] = useState<StaffEmailLevel | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!saving) setRequested(null);
  }, [stored, saving]);
  const shown = requested ?? stored;

  async function choose(level: StaffEmailLevel) {
    if (saving) return;
    setRequested(level);
    setFailed(false);
    setSaving(true);
    try {
      await saveStaffEmailLevel(userId, level);
      successNotice.show("Email choice saved.");
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Panel className="account-settings-panel" aria-labelledby="staff-email-heading">
      <div className="panel-heading">
        <div>
          <h2 id="staff-email-heading">Email me about</h2>
          <p id="staff-email-times">
            Urgent email comes at any hour. All other email waits from midnight to 7:00 AM ET and comes as one.
          </p>
        </div>
      </div>
      <fieldset
        aria-describedby="staff-email-times"
        aria-labelledby="staff-email-heading"
        className="staff-email-choices"
      >
        {CHOICES.map(({ level, label, description }) => (
          <label className="control-presentation-option" data-selected={shown === level ? "true" : "false"} key={level}>
            <input
              aria-describedby={`staff-email-${level}-description`}
              aria-disabled={saving}
              aria-labelledby={`staff-email-${level}-label`}
              checked={shown === level}
              name="staff-email"
              onChange={() => void choose(level)}
              type="radio"
              value={level}
            />
            <span>
              <strong id={`staff-email-${level}-label`}>{label}</strong>
              <span id={`staff-email-${level}-description`}>{description}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {failed ? <InlineMessage tone="error">Your email choice could not be stored. Try again.</InlineMessage> : null}
    </Panel>
  );
}
