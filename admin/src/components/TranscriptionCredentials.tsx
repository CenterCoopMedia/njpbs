import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { can, type Principal } from "../../../packages/content-core/src/rbac";
import {
  disconnectTranscriptionCredential,
  listTranscriptionCredentials,
  saveTranscriptionCredential,
  transcriptionCredentialError,
  type TranscriptionCredential,
  type TranscriptionCredentialScope,
} from "../lib/transcription-credentials";
import { mediaLabels } from "../lib/media-labels";
import { Button, InlineMessage, Panel, StatusBadge, TextInput } from "./ui/Primitives";
import "./TranscriptionCredentials.css";

interface Props {
  principal: Principal;
  getIdToken: () => Promise<string>;
}

/** Where a link to the keys goes. The section opens for it. */
export const TRANSCRIPTION_KEYS_ID = "transcription-keys";

/**
 * The person's own transcription key, and the station's for those who manage settings, in Account
 * settings (#1490). Closed until asked for, so an ordinary visit reads no key status.
 */
export function TranscriptionCredentials({ principal, getIdToken }: Props) {
  const [linked] = useState(() => window.location.hash === `#${TRANSCRIPTION_KEYS_ID}`);
  // Once opened, the forms stay mounted, so closing the section never drops a typed key.
  const [opened, setOpened] = useState(linked);
  const section = useRef<HTMLDetailsElement>(null);
  // The browser looks for the linked section before this page has loaded it.
  useEffect(() => {
    if (!linked) return;
    section.current?.scrollIntoView({ block: "start", behavior: "instant" });
    section.current?.querySelector("summary")?.focus({ preventScroll: true });
  }, [linked]);
  if (!principal.id) return null;
  return (
    <Panel className="account-settings-panel">
      <details
        className="transcription-credentials"
        id={TRANSCRIPTION_KEYS_ID}
        onToggle={(event) => event.currentTarget.open && setOpened(true)}
        open={linked}
        ref={section}
      >
        <summary>
          <h2>{mediaLabels.transcriptionKeys}</h2>
          <span>Save an ElevenLabs key for paid video transcription.</span>
        </summary>
        {opened ? (
          <div className="transcription-credentials-forms">
            <p>
              Choose a saved key under New transcript in a video. Saving a key does not check it, start a transcription
              or cost anything.
            </p>
            <CredentialForm key={`${principal.id}:personal`} scope="personal" getIdToken={getIdToken} />
            {can(principal, "settings.manage", {}) ? (
              <CredentialForm key={`${principal.id}:organization`} scope="organization" getIdToken={getIdToken} />
            ) : null}
          </div>
        ) : null}
      </details>
    </Panel>
  );
}

function CredentialForm({
  scope,
  getIdToken,
}: {
  scope: TranscriptionCredentialScope;
  getIdToken: Props["getIdToken"];
}) {
  const [credential, setCredential] = useState<TranscriptionCredential | null>(null);
  const [key, setKey] = useState("");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(true);
  const pendingRef = useRef(false);
  const helpId = useId();
  const title = scope === "personal" ? "Your private key" : "Station default key";
  const blocked = loading || pending || needsReload;
  const validKey = /^[\x21-\x7e]{16,4096}$/.test(key);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Key text stays in this component's state only. Unmount releases the state;
  // submission clears the input before waiting for authentication or the network.
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const result = await listTranscriptionCredentials(await getIdToken(), scope);
        if (!current) return;
        setCredential(
          result.credentials.find((value) => value.scope === scope && value.provider === "elevenlabs") ?? null,
        );
        setNeedsReload(false);
      } catch (error) {
        if (current) {
          setNeedsReload(true);
          setError(transcriptionCredentialError(error, false));
        }
      } finally {
        if (current) setLoading(false);
      }
    })();
    return () => {
      current = false;
    };
  }, [scope, getIdToken, refresh]);

  async function mutate(operation: "save" | "disconnect") {
    if (
      blocked ||
      pendingRef.current ||
      (operation === "save" ? !validKey : !credential?.configured || !confirmDisconnect)
    )
      return;
    pendingRef.current = true;
    const submittedKey = key;
    setKey("");
    setPending(true);
    setError("");
    setNotice("");
    setConfirmDisconnect(false);
    try {
      const token = await getIdToken();
      if (!mounted.current) return;
      const result =
        operation === "save"
          ? await saveTranscriptionCredential(token, scope, submittedKey, credential?.revision ?? 0)
          : await disconnectTranscriptionCredential(token, scope, credential!.revision);
      if (!mounted.current) return;
      setCredential(result.credential);
      setNotice(operation === "save" ? "Key saved. It has not been verified." : "Key disconnected.");
    } catch (error) {
      if (mounted.current) {
        setNeedsReload(true);
        setError(transcriptionCredentialError(error, true));
      }
    } finally {
      pendingRef.current = false;
      if (mounted.current) setPending(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void mutate("save");
  }
  return (
    <form className="transcription-credential-form" aria-label={title} onSubmit={submit}>
      <h3>{title}</h3>
      <p>
        {scope === "personal"
          ? "Only your account can manage this key."
          : "Administrators with global settings access can manage the station default."}
      </p>
      {loading ? (
        <p role="status">Loading key status.</p>
      ) : (
        <p>
          <StatusBadge>{credential?.configured ? "Configured · unverified" : "Not configured"}</StatusBadge>
        </p>
      )}
      {credential?.updatedAt && Number.isFinite(Date.parse(credential.updatedAt)) ? (
        <p>
          Last changed {new Date(credential.updatedAt).toLocaleString("en-US", { timeZone: "America/New_York" })} ET.
        </p>
      ) : null}
      <label>
        ElevenLabs API key
        <TextInput
          type="password"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={key}
          minLength={16}
          maxLength={4096}
          disabled={blocked || confirmDisconnect}
          aria-describedby={helpId}
          onChange={(event) => setKey(event.target.value)}
        />
      </label>
      <p id={helpId}>
        Enter 16 to 4096 printable characters without spaces. A saved key is never shown again; enter a new one to
        replace it.
      </p>
      <div className="transcription-credential-buttons">
        <Button type="submit" variant="primary" disabled={blocked || !validKey || confirmDisconnect}>
          {pending ? "Saving change" : credential?.configured ? "Replace key" : "Save key"}
        </Button>
        {key ? (
          <Button disabled={pending} onClick={() => setKey("")}>
            Clear key entry
          </Button>
        ) : null}
        {credential?.configured && !confirmDisconnect ? (
          <Button disabled={blocked || key.length > 0} onClick={() => setConfirmDisconnect(true)}>
            Disconnect key
          </Button>
        ) : null}
        {needsReload ? (
          <Button
            disabled={pending || loading}
            onClick={() => {
              setKey("");
              setNotice("");
              setRefresh((value) => value + 1);
            }}
          >
            Reload key status
          </Button>
        ) : null}
      </div>
      {confirmDisconnect ? (
        <div>
          <p>
            Disconnect this {scope === "personal" ? "private" : "station default"} key? Saved transcripts remain
            available.
          </p>
          <div className="transcription-credential-buttons">
            <Button variant="danger" disabled={blocked} onClick={() => void mutate("disconnect")}>
              Confirm disconnect
            </Button>
            <Button disabled={pending} onClick={() => setConfirmDisconnect(false)}>
              Cancel disconnect
            </Button>
          </div>
        </div>
      ) : null}
      {pending ? <p role="status">Saving key configuration.</p> : notice ? <p role="status">{notice}</p> : null}
      {error ? (
        <InlineMessage tone="error" title="Key configuration needs attention">
          {error}
        </InlineMessage>
      ) : null}
    </form>
  );
}
