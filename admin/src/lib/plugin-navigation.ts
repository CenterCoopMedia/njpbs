import { createContext, useEffect, useState } from "react";
import type { NavDestinationDef } from "./nav-destinations";
import { pluginApi, type PluginScreenHost } from "./plugins";
import { pluginScreenPath, stripTrailingSlash } from "./routes";

// The plugin screens in the menu (docs/cms/plugins.md, "Install model"). The server applies the off
// switch and the access level to the list, and each screen asks it again when it opens.

export type PluginMenuItem = Pick<PluginScreenHost, "id" | "name" | "screens">;

const NO_PLUGINS: readonly PluginMenuItem[] = [];
const STORAGE_KEY = "njpbs-admin:plugin-menu";

/** The shell reads the list one time. The rail settings use the same one. */
export const PluginMenuContext = createContext(NO_PLUGINS);

export function pluginNavDestinations(plugins: readonly PluginMenuItem[]): NavDestinationDef[] {
  return plugins.map(({ id, name, screens }) => ({
    id: `plugin:${id}`,
    group: "Plugins",
    label: name,
    icon: screens[0].icon,
    to: pluginScreenPath(id, screens[0].id),
    visible: () => true,
    activeFor: (pathname) => screens.some((screen) => stripTrailingSlash(pathname) === pluginScreenPath(id, screen.id)),
    ...(screens.length > 1 && {
      subitems: screens.map((screen) => ({ id: screen.id, label: screen.title, to: pluginScreenPath(id, screen.id) })),
    }),
  }));
}

// The last list, so the next load draws the menu once and nothing moves.
function remembered(userId: string): readonly PluginMenuItem[] {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as {
      userId: string;
      plugins: PluginMenuItem[];
    } | null;
    if (stored?.userId !== userId) return NO_PLUGINS;
    // A list this release cannot draw is dropped here.
    pluginNavDestinations(stored.plugins);
    return stored.plugins;
  } catch {
    return NO_PLUGINS;
  }
}

function remember(userId: string, plugins: readonly PluginMenuItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ userId, plugins }));
  } catch {
    // Without storage the menu waits for the server on each load.
  }
}

/**
 * The plugin screens `userId` can open, or none for a null `userId`. `managing` is true on the Plugins
 * page: leaving it reads the list again, so a plugin turned on or off there shows without a reload. A
 * failed read keeps the last list.
 */
export function usePluginMenu(
  getIdToken: (() => Promise<string>) | undefined,
  userId: string | null,
  managing: boolean,
): readonly PluginMenuItem[] {
  const [menu, setMenu] = useState(() => ({ userId, plugins: userId ? remembered(userId) : NO_PLUGINS }));
  if (menu.userId !== userId) setMenu({ userId, plugins: userId ? remembered(userId) : NO_PLUGINS });
  useEffect(() => {
    if (!getIdToken || !userId || managing) return;
    let current = true;
    pluginApi(getIdToken)
      .screens()
      .then(
        (hosts) => {
          if (!current) return;
          const plugins = hosts.map(({ id, name, screens }) => ({ id, name, screens }));
          remember(userId, plugins);
          // An equal list keeps its identity, so an open rail draft is not replaced.
          setMenu((shown) => (JSON.stringify(shown.plugins) === JSON.stringify(plugins) ? shown : { userId, plugins }));
        },
        () => {},
      );
    return () => {
      current = false;
    };
  }, [getIdToken, userId, managing]);
  return menu.userId === userId ? menu.plugins : NO_PLUGINS;
}
