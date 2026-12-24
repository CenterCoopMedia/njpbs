import { createContext, useContext, useEffect, useState } from "react";
import type { PublishedSettingsVersion } from "../lib/functions";
import { Button, InlineMessage } from "./ui/Primitives";

type LoadVersions = (settingsId: string) => Promise<PublishedSettingsVersion[]>;

/** Reads the published versions of a setting. The Admin settings route supplies it once for every section. */
export const SettingsVersionsContext = createContext<LoadVersions | null>(null);

type Versions = { status: "loading" } | { status: "error" } | { status: "ready"; entries: PublishedSettingsVersion[] };

const versionTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

interface SettingsVersionsProps<TDraft, TValues> {
  settingsId: string;
  /** The saved document version. A save or publication changes it. */
  savedVersion: number | null;
  draft: TDraft;
  saved: TValues;
  dirty: boolean;
  disabled: boolean;
  toDraft: (values: TValues) => TDraft;
  /** Replaces the draft in the form. Nothing is saved. */
  onReplace: (draft: TDraft) => void;
}

/**
 * The way back from a wrong change. Discard changes returns the form to the saved draft, and an earlier
 * published version goes into the form as unsaved changes. Staff then save and publish as usual. Both keep
 * the replaced draft, so one press brings it back until the next save.
 */
export function SettingsVersions<TDraft, TValues>({
  settingsId,
  savedVersion,
  draft,
  saved,
  dirty,
  disabled,
  toDraft,
  onReplace,
}: SettingsVersionsProps<TDraft, TValues>) {
  const loadVersions = useContext(SettingsVersionsContext);
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [versions, setVersions] = useState<Versions>({ status: "loading" });
  const [replaced, setReplaced] = useState<{ draft: TDraft; message: string } | null>(null);

  useEffect(() => setReplaced(null), [savedVersion]);

  useEffect(() => {
    if (!open || !loadVersions) return;
    let cancelled = false;
    setVersions({ status: "loading" });
    loadVersions(settingsId)
      .then((entries) => {
        if (!cancelled) setVersions({ status: "ready", entries });
      })
      .catch(() => {
        if (!cancelled) setVersions({ status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [open, loadVersions, settingsId, savedVersion, attempt]);

  function replace(next: TDraft, message: string) {
    setReplaced({ draft, message });
    onReplace(next);
  }

  return (
    <section className="settings-versions" aria-label="Undo changes">
      <Button
        disabled={disabled || !dirty}
        onClick={() => replace(toDraft(saved), "Your changes are discarded. The form shows the saved draft.")}
      >
        Discard changes
      </Button>
      <div aria-live="polite">
        {replaced ? (
          <InlineMessage tone="info">
            <p>{replaced.message}</p>
            <Button
              disabled={disabled}
              onClick={() => {
                onReplace(replaced.draft);
                setReplaced(null);
              }}
            >
              Undo
            </Button>
          </InlineMessage>
        ) : null}
      </div>
      {loadVersions ? (
        <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary>Earlier published versions</summary>
          {versions.status === "loading" ? (
            <p className="muted" role="status">
              Loading versions…
            </p>
          ) : versions.status === "error" ? (
            <InlineMessage tone="error">
              <p>The earlier versions could not be loaded.</p>
              <Button onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
            </InlineMessage>
          ) : versions.entries.length === 0 ? (
            <p className="muted">No published version yet.</p>
          ) : (
            <ul className="settings-versions-list">
              {versions.entries.map((entry, index) => {
                const name = `version ${entry.version}`;
                return (
                  <li key={entry.version}>
                    <p>
                      <strong>Version {entry.version}</strong>
                      {index === 0 ? " · Published last" : null}
                      <span className="muted">
                        <time dateTime={entry.publishedAt}>{versionTime.format(new Date(entry.publishedAt))}</time>
                        {entry.publishedBy ? `, ${entry.publishedBy}` : null}
                      </span>
                    </p>
                    <Button
                      aria-label={`Use ${name}`}
                      disabled={disabled}
                      onClick={() =>
                        replace(
                          toDraft(entry.values as TValues),
                          `The form shows ${name}. The public site changes when you save the draft and publish it.`,
                        )
                      }
                    >
                      Use
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </details>
      ) : null}
    </section>
  );
}
