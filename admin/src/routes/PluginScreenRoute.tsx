import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { can } from "../../../packages/content-core/src/rbac";
import { DatasetLibraryDialog } from "../components/DatasetLibraryDialog";
import { ComponentEditorDialog } from "../components/ComponentEditorDialog";
import { LoadingIndicator } from "../components/ui/LoadingIndicator";
import { Button, EmptyState, InlineMessage } from "../components/ui/Primitives";
import { useAuth } from "../context/AuthContext";
import { canAccessAdmin, canApproveDatasets, canUseContentStudio } from "../lib/access";
import { datasetApi } from "../lib/datasets";
import { publicSiteOrigin } from "../lib/dev-origins";
import { pluginFileUrl } from "../lib/functions";
import { pluginCalls, pluginNonce } from "../lib/plugin-bridge";
import { connectPluginFrame, type PluginEvent } from "../../../packages/content-core/src/plugin-frame";
import { pluginApi, type PluginScreenHost } from "../lib/plugins";
import { pluginScreenPath, pluginsPath } from "../lib/routes";
import { fetchStaffSiteRead } from "../lib/staff-site-read";
import { QuickEditLeaveGuard } from "./QuickEditLeaveGuard";
import { RequireCapability } from "./RequireCapability";
import { useShell } from "./ShellContext";
import "./PluginScreenRoute.css";

const FIRST_HEIGHT = 720;
type Notice = { kind: "info" | "success" | "error"; text: string };

/** One file of the public content API. No sign-in goes with it in production. */
async function readPublicContent(path: string): Promise<unknown> {
  const response = await fetchStaffSiteRead(`${publicSiteOrigin}${path}`, {
    credentials: "omit",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Public content answered ${response.status}`);
  return response.json();
}

/** One sealed load of one screen. A new `key` makes a new frame, nonce and channel. */
function SealedScreen({
  plugin,
  screenId,
  getIdToken,
  onReopen,
}: {
  plugin: PluginScreenHost;
  screenId: string;
  getIdToken: () => Promise<string>;
  onReopen: () => void;
}) {
  const { principal } = useShell();
  const navigate = useNavigate();
  const screen = plugin.screens.find((item) => item.id === screenId)!;
  const holder = useRef<HTMLDivElement>(null);
  const send = useRef<(event: PluginEvent) => void>(() => {});
  const [height, setHeight] = useState(FIRST_HEIGHT);
  const [closed, setClosed] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [draft, setDraft] = useState<{ datasetId: string; key: string } | null>(null);
  const draftOpen = useRef(false);
  const [connectionKey, setConnectionKey] = useState<string | null>(null);
  const datasets = useMemo(() => datasetApi(getIdToken), [getIdToken]);
  // Calls read the current session here. A profile update must not reload the frame: it holds unsaved entries.
  const session = useRef({ principal, getIdToken, datasets, navigate });
  session.current = { principal, getIdToken, datasets, navigate };

  useEffect(() => {
    const nonce = pluginNonce();
    // The frame is made here, with its listeners, so no load or message can come before them.
    const frame = document.createElement("iframe");
    frame.title = `${screen.title}, ${plugin.name}`;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.className = "plugin-screen-frame";
    frame.src = pluginFileUrl(plugin.id, plugin.digest, screen.entry, nonce);
    const connection = connectPluginFrame({
      frame,
      nonce,
      onClosed: () => {
        frame.remove();
        setClosed(true);
      },
      call: (method, params) => {
        const now = session.current;
        return pluginCalls({
          plugin,
          datasets: now.datasets,
          plugins: pluginApi(now.getIdToken),
          readPublic: readPublicContent,
          rights: {
            readDatasets: canUseContentStudio(now.principal),
            editDatasets: can(now.principal, "content.create", { ownerId: now.principal.id, unassignedDraft: true }),
            approveDatasets: canApproveDatasets(now.principal),
          },
          ui: {
            // Boardwalk has one theme.
            theme: "light",
            openDraft: (datasetId, key) => {
              if (draftOpen.current) return false;
              draftOpen.current = true;
              setDraft({ datasetId, key });
              return true;
            },
            openConnection: setConnectionKey,
            resize: setHeight,
            notify: (kind, text) => setNotice({ kind, text }),
            navigate: (next) => now.navigate(pluginScreenPath(plugin.id, next)),
          },
        })(method, params);
      },
    });
    send.current = connection.send;
    holder.current?.append(frame);
    return () => {
      connection.close();
      frame.remove();
    };
  }, [plugin, screen]);

  const connected = plugin.datasets.find((item) => item.key === connectionKey);
  return (
    <>
      {closed ? (
        <InlineMessage tone="warning" title="This screen closed">
          <p>The plugin left its page, so Boardwalk closed it. Entries you had not saved are gone.</p>
          <Button onClick={onReopen}>Open it again</Button>
        </InlineMessage>
      ) : (
        <div ref={holder} className="plugin-screen-holder" style={{ height }} />
      )}
      <div className="plugin-screen-notice">
        {notice ? (
          <InlineMessage tone={notice.kind} role="status">
            <p>
              {plugin.name}: {notice.text}
            </p>
            <Button onClick={() => setNotice(null)}>Dismiss</Button>
          </InlineMessage>
        ) : null}
      </div>
      {draft ? (
        <DatasetLibraryDialog
          api={datasets}
          principal={principal}
          selectedId={draft.datasetId}
          onClose={() => {
            send.current({ event: "dataset-changed", key: draft.key });
            draftOpen.current = false;
            setDraft(null);
          }}
        />
      ) : null}
      <ComponentEditorDialog
        open={Boolean(connected)}
        title={`Data updates for ${connected?.title ?? "this dataset"}`}
        onClose={() => setConnectionKey(null)}
      >
        <p>
          Pause, resume or approve updates on the Plugins page. It opens in a new tab, so this screen keeps your
          entries.
        </p>
        <a href={`${pluginsPath()}?plugin=${encodeURIComponent(plugin.id)}`} target="_blank" rel="noreferrer">
          Open {plugin.name} in Plugins
        </a>
      </ComponentEditorDialog>
    </>
  );
}

export function PluginScreenSurface({ getIdToken }: { getIdToken: () => Promise<string> }) {
  const { pluginId, screenId } = useParams();
  const [plugins, setPlugins] = useState<PluginScreenHost[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState(0);
  const load = useCallback(() => {
    let active = true;
    setPlugins(null);
    setFailed(false);
    pluginApi(getIdToken)
      .screens()
      .then(
        (result) => active && setPlugins(result),
        () => active && setFailed(true),
      );
    return () => {
      active = false;
    };
  }, [getIdToken]);
  // Reopening reads the plugin again: it may have a new version or be off.
  useEffect(load, [load, opened]);

  const plugin = plugins?.find((item) => item.id === pluginId);
  const screen = plugin?.screens.find((item) => item.id === screenId);
  return (
    <section className="plugin-screen" aria-busy={!plugins && !failed}>
      <QuickEditLeaveGuard />
      {failed ? (
        <InlineMessage tone="error" title="This screen could not be loaded">
          <Button onClick={() => setOpened((value) => value + 1)}>Try again</Button>
        </InlineMessage>
      ) : !plugins ? (
        <div className="plugin-screen-holder" style={{ height: FIRST_HEIGHT }}>
          <LoadingIndicator label="Loading plugin screen" />
        </div>
      ) : plugin && screen ? (
        <SealedScreen
          key={`${plugin.digest}:${screen.id}:${opened}`}
          plugin={plugin}
          screenId={screen.id}
          getIdToken={getIdToken}
          onReopen={() => setOpened((value) => value + 1)}
        />
      ) : (
        <EmptyState title="This plugin screen is not available">
          <p>The plugin may be off, or your access level may not include it. Ask an admin.</p>
          <Link to="/">Go to Home</Link>
        </EmptyState>
      )}
    </section>
  );
}

export function PluginScreenRoute() {
  const { getIdToken } = useAuth();
  return (
    <RequireCapability allowed={canAccessAdmin} notice="Plugin screens are not available for your account.">
      <PluginScreenSurface getIdToken={getIdToken} />
    </RequireCapability>
  );
}
