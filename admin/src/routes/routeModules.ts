import { liveProductionEnabled } from "../lib/live-production-access";
import { adminPerf, type RouteCategory } from "../lib/perf-receipts";
import { routeCategoryForPath } from "../lib/routes";
import { loadPageFile } from "../lib/page-file-load";

// Every route module loads through the shared loader, so a file removed by a release reaches the
// route error boundary as a PageFileLoadError.
const page =
  <T>(load: () => Promise<T>) =>
  () =>
    loadPageFile(load);

const loadAccountSettingsRoute = page(() => import("./AccountSettingsRoute"));
const loadProfileRoutes = page(() => import("./profile-chunk"));
const loadAuthorProfileRoute = loadProfileRoutes;
const loadAuthorProfilesRoute = loadProfileRoutes;
const loadAdminSettingsRoute = page(() => import("./AdminSettingsRoute"));
const loadCostLedgerRoute = loadAdminSettingsRoute;
const loadDeskRoutes = page(() => import("./desk-chunk"));
const loadAnalyticsRoute = loadDeskRoutes;
const loadActivityRoute = loadDeskRoutes;
const loadContentLayout = page(() => import("./ContentLayout"));
const loadPostTemplatesRoute = page(() => import("./PostTemplatesRoute"));
const loadStoryListsRoute = page(() => import("./StoryListsRoute"));
const loadContentWorkspace = page(() => import("../components/ContentTab"));
const loadDashboardRoute = page(() => import("./DashboardRoute"));
const loadMediaRoute = page(() => import("./MediaRoute"));
const loadNotFoundRoute = page(() => import("./NotFound"));
const loadQueueRoute = page(() => import("./QueueRoute"));
const loadReportsRoute = loadDeskRoutes;
const loadGuideResourceRoutes = page(() => import("./guide-resource-chunk"));
const loadGuideRoute = loadGuideResourceRoutes;
const loadResourcesRoute = loadGuideResourceRoutes;
const loadStaffRoute = page(() => import("./StaffRoute"));

export const adminRouteModules = {
  accountSettings: loadAccountSettingsRoute,
  accountProfile: loadAuthorProfileRoute,
  authorProfiles: loadAuthorProfilesRoute,
  adminSettings: loadAdminSettingsRoute,
  costs: loadCostLedgerRoute,
  activity: loadActivityRoute,
  analytics: loadAnalyticsRoute,
  content: loadContentLayout,
  open: page(() => import("./OpenContentRoute")),
  postTemplates: loadPostTemplatesRoute,
  storyLists: loadStoryListsRoute,
  cuez: page(() => import("./cuez-storydesk")),
  dashboard: loadDashboardRoute,
  media: loadMediaRoute,
  voiceovers: loadMediaRoute,
  notFound: loadNotFoundRoute,
  queue: loadQueueRoute,
  reports: loadReportsRoute,
  guide: loadGuideRoute,
  whatsNew: page(() => import("./WhatsNewRoute")),
  resources: loadResourcesRoute,
  liveProduction: page(async () =>
    liveProductionEnabled() ? await import("./LiveProductionRoute") : await loadNotFoundRoute(),
  ),
  staff: loadStaffRoute,
  plugins: page(() => import("./PluginsRoute")),
  pluginScreen: page(() => import("./PluginScreenRoute")),
};

// Outside the preload map: the route exists on development only (#1395).
export const loadSpotlightArchiveRoute = page(() => import("./SpotlightArchiveRoute"));

export interface InitialRoutePreloaders {
  accountSettings: () => Promise<unknown>;
  accountProfile: () => Promise<unknown>;
  authorProfiles: () => Promise<unknown>;
  adminSettings: () => Promise<unknown>;
  costs: () => Promise<unknown>;
  activity: () => Promise<unknown>;
  analytics: () => Promise<unknown>;
  content: () => Promise<unknown>;
  open: () => Promise<unknown>;
  postTemplates: () => Promise<unknown>;
  storyLists: () => Promise<unknown>;
  cuez: () => Promise<unknown>;
  dashboard: () => Promise<unknown>;
  media: () => Promise<unknown>;
  voiceovers: () => Promise<unknown>;
  notFound: () => Promise<unknown>;
  queue: () => Promise<unknown>;
  reports: () => Promise<unknown>;
  guide: () => Promise<unknown>;
  whatsNew: () => Promise<unknown>;
  resources: () => Promise<unknown>;
  liveProduction: () => Promise<unknown>;
  staff: () => Promise<unknown>;
  plugins: () => Promise<unknown>;
  pluginScreen: () => Promise<unknown>;
}

// The loader map every speculative start uses: `adminRouteModules` with one deliberate
// difference. ContentLayout is the small routed boundary, so starting it alone leaves the
// heaviest graph -- the editor workspace and the rich-text family behind it -- for after the
// click. Starting both in parallel is what makes a content destination worth preloading at all,
// on the addressed startup path (#998) and on an intent prefetch (#1065) alike.
export const adminRoutePreloaders: InitialRoutePreloaders = {
  ...adminRouteModules,
  content: () => Promise.all([loadContentLayout(), loadContentWorkspace()]),
};

// The one route-to-import map. A key here names a loader in `adminRouteModules`, and the map
// below is the only place a path becomes one of those names, so the initial addressed preload
// and the intent prefetch (#1065) start the same module rather than keeping two registries that
// can drift.
export type RouteModuleKey = keyof typeof adminRouteModules;

const MODULE_KEY_FOR_ROUTE_CATEGORY: Record<RouteCategory, RouteModuleKey> = {
  cuez: "cuez",
  dashboard: "dashboard",
  content: "content",
  open: "open",
  "post-templates": "postTemplates",
  "story-lists": "storyLists",
  activity: "activity",
  analytics: "analytics",
  media: "media",
  voiceovers: "voiceovers",
  queue: "queue",
  reports: "reports",
  guide: "guide",
  "whats-new": "whatsNew",
  resources: "resources",
  "live-production": "liveProduction",
  "account-settings": "accountSettings",
  "account-profile": "accountProfile",
  "author-profiles": "authorProfiles",
  "admin-settings": "adminSettings",
  costs: "costs",
  "staff-access": "staff",
  plugins: "plugins",
  "plugin-screen": "pluginScreen",
  "not-found": "notFound",
};

// Which module a pathname needs. Built on the receipt's route category rather than a second
// chain of path comparisons: the category split is already the addressed-route split, so a new
// route is named once in `routes.ts` and reaches both call sites. An address outside the known
// vocabulary resolves to the not-found module, exactly as navigation would.
export function routeModuleKeyForPath(pathname: string): RouteModuleKey {
  return MODULE_KEY_FOR_ROUTE_CATEGORY[routeCategoryForPath(pathname)];
}

// Start only the public JavaScript graph for the addressed route. This does not
// create a router, render the shell, or read user data. App keeps all three behind
// the existing admission and confirmed-profile boundary.
//
// The download is timed as its own boundary in the performance receipt (#1064), by route
// category rather than by address, so a slow session can be separated into route download
// and everything else without recording which page or record was open.
export async function preloadInitialRoute(
  pathname: string,
  modules: InitialRoutePreloaders = adminRoutePreloaders,
): Promise<void> {
  const operation = adminPerf.begin("route-load", {
    route: routeCategoryForPath(pathname),
  });
  try {
    await startAddressedModule(pathname, modules);
    operation.end({ outcome: "ok" });
  } catch (error) {
    operation.end({ outcome: "error" });
    throw error;
  }
}

async function startAddressedModule(path: string, modules: InitialRoutePreloaders): Promise<void> {
  await modules[routeModuleKeyForPath(path)]();
}
