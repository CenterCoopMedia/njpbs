import { capturedGroup } from "./build/chunk-groups";
import { whatsNewIdPlugin } from "./build/whats-new-id";
import { adminAssetHeadersPlugin } from "./build/asset-headers";
import { adminAssetLimitsPlugin } from "./build/asset-limits";
import { firstLoadPlugin } from "./build/first-load";
import { homeHeroCatalogPlugin } from "./build/home-hero-catalog";
import { njDecidesAssetsPlugin } from "./build/nj-decides-assets";
import { localPluginFilesPlugin } from "./build/plugin-files";
import { publicFontsPlugin } from "./build/public-fonts";
import { boardwalkGuideContentPlugin } from "./build/boardwalk-guide-content";
import { politicsResourceContentPlugin } from "./build/politics-resource-content";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { execFileSync } from "node:child_process";
import firebaseConfig from "../firebase.json";
import { resolveAdminBuildRevision } from "../scripts/lib/admin-build-revision.mjs";
import { resolveFirebaseEmulatorConfig } from "../scripts/firebase-emulator-config.mjs";
import { resolveFirebaseConfig } from "./src/lib/firebase-config";
import {
  parseAdminStatusManifest,
  type AdminStatusManifest,
} from "./src/lib/admin-status";

function unavailableAdminStatusManifest(): AdminStatusManifest {
  const generatedAt = new Date().toISOString();
  return {
    schemaVersion: 2,
    status: "unavailable",
    environment: "Local",
    generatedAt,
    refreshAfter: generatedAt,
    build: null,
    milestone: null,
    milestones: null,
  };
}

function readAdminStatusManifest(): AdminStatusManifest {
  const encoded = process.env.ADMIN_STATUS_MANIFEST_BASE64;
  if (!encoded) return unavailableAdminStatusManifest();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error("ADMIN_STATUS_MANIFEST_BASE64 is not valid base64.");
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  } catch {
    throw new Error("ADMIN_STATUS_MANIFEST_BASE64 does not contain valid JSON.");
  }
  return parseAdminStatusManifest(value, process.env.CANONICAL_GITHUB_REPOSITORY ?? "");
}

function adminStatusManifestPlugin(): Plugin {
  const responseBody = (includeMilestones = false) => {
    const manifest = readAdminStatusManifest();
    if (includeMilestones) return `${JSON.stringify(manifest)}\n`;
    // Only the staff-protected asset can contain private repository milestones. The public
    // asset also leaves out build.version: tabs opened before it existed refuse any other build
    // key, and this asset is their update check.
    const build = manifest.build && { revision: manifest.build.revision, builtAt: manifest.build.builtAt };
    return `${JSON.stringify({ ...manifest, build, milestone: null, milestones: null })}\n`;
  };
  return {
    name: "admin-status-manifest",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = new URL(request.url ?? "/", "http://admin.local").pathname;
        const includeMilestones = pathname === "/guide-content/admin-status.json";
        if (pathname !== "/admin-status.json" && !includeMilestones) {
          next();
          return;
        }
        response.statusCode = 200;
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        // Vite development has no Pages staff admission, so it cannot serve the catalog.
        response.end(includeMilestones
          ? `${JSON.stringify(unavailableAdminStatusManifest())}\n`
          : responseBody());
      });
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "admin-status.json",
        source: responseBody(),
      });
      this.emitFile({
        type: "asset",
        fileName: "guide-content/admin-status.json",
        source: responseBody(true),
      });
    },
  };
}

// The commit this build was produced from, when a reviewed status manifest did not supply one.
// A checkout without git, or without history, simply has no revision to report.
function checkedOutRevision(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/**
 * Node's server closes a connection that has been idle for a few seconds. Playwright reuses its
 * connections, so a request sent at that moment failed with ECONNRESET (#1809).
 */
function keepDevConnectionsPlugin(): Plugin {
  return {
    name: "keep-dev-connections",
    configureServer(server) {
      if (server.httpServer && "keepAliveTimeout" in server.httpServer) server.httpServer.keepAliveTimeout = 0;
    },
  };
}

export default defineConfig(({ mode }) => {
  const emulatorConfig = resolveFirebaseEmulatorConfig(firebaseConfig);
  const { auth, firestore, functions } = emulatorConfig.emulators;
  // Handed to the client as one defined constant rather than an environment lookup: an
  // optional import.meta.env read expands to the whole environment object and would serialize
  // every VITE_* value into the bundle (#1064, admin public environment boundary).
  const sourceRevision = checkedOutRevision()?.trim() ?? null;
  const buildRevision = resolveAdminBuildRevision({
    manifest: readAdminStatusManifest(),
    gitRevision: sourceRevision,
  });

  return {
    server: {
      allowedHosts: (loadEnv(mode, import.meta.dirname, "ADMIN_DEV_ALLOWED_HOSTS").ADMIN_DEV_ALLOWED_HOSTS ?? "")
        .split(",")
        .map(host => host.trim())
        .filter(Boolean),
    },
    // The meaning-search worker is outside the initial dependency scan. Discovering
    // Transformers after an Images search otherwise reloads the active gallery tab.
    optimizeDeps: { include: ["@huggingface/transformers"] },
    plugins: [
      whatsNewIdPlugin(),
      homeHeroCatalogPlugin(),
      keepDevConnectionsPlugin(),
      njDecidesAssetsPlugin(),
      publicFontsPlugin(),
      boardwalkGuideContentPlugin(),
      politicsResourceContentPlugin(),
      react(),
      tailwindcss(),
      adminStatusManifestPlugin(),
      localPluginFilesPlugin(
        () => `http://127.0.0.1:${functions.port}/${resolveFirebaseConfig(loadEnv(mode, import.meta.dirname, "VITE_FIREBASE_PROJECT_ID"), { emulatorMode: true }).projectId}/us-central1`,
      ),
      adminAssetHeadersPlugin(),
      adminAssetLimitsPlugin(),
      firstLoadPlugin(),
    ],
    define: {
      __CANONICAL_GITHUB_REPOSITORY__: JSON.stringify(
        loadEnv(mode, import.meta.dirname, "VITE_CANONICAL_GITHUB_REPOSITORY").VITE_CANONICAL_GITHUB_REPOSITORY ?? "",
      ),
      __CMS_BROWSER_DEPLOYMENT_ENVIRONMENT__: JSON.stringify(
        loadEnv(mode, import.meta.dirname, "VITE_CMS_DEPLOYMENT_ENVIRONMENT").VITE_CMS_DEPLOYMENT_ENVIRONMENT ?? "production",
      ),
      "import.meta.env.VITE_AUTH_EMULATOR_PORT": JSON.stringify(String(auth.port)),
      "import.meta.env.VITE_FIRESTORE_EMULATOR_PORT": JSON.stringify(String(firestore.port)),
      "import.meta.env.VITE_FUNCTIONS_EMULATOR_PORT": JSON.stringify(String(functions.port)),
      __ADMIN_BUILD_REVISION__: JSON.stringify(buildRevision),
      __ADMIN_BUILD_VERSION__: JSON.stringify(
        /^v[0-9]+\.[0-9]+\.[0-9]+$/.test(process.env.NJPBS_RELEASE_VERSION ?? "")
          ? process.env.NJPBS_RELEASE_VERSION
          : null,
      ),
      __ADMIN_SOURCE_REVISION__: JSON.stringify(
        sourceRevision && /^[0-9a-f]{40}$/.test(sourceRevision) ? sourceRevision : null,
      ),
    },
    build: {
      rolldownOptions: {
        output: {
          // Firebase remains an initial dependency because AuthProvider must restore the session
          // before any route mounts, but it does not need to be fused to the application entry.
          // Keep it cacheable as vendor code; route dynamic imports above then become their own
          // destination chunks. The build contract keeps every emitted chunk below Vite's 500 kB
          // warning instead of hiding regressions by raising that threshold (#614).
          codeSplitting: {
            groups: [
              // Keep the reviewed town snapshot cacheable beside the lazy Page preview.
              // Static imports preserve synchronous rendering without filling BlockEditor.
              capturedGroup({
                name: "town-lookup",
                test: /packages[\\/]content-core[\\/](?:src[\\/]town-(?:lookup-(?:render|controls)|election-trends)\.ts|data[\\/]nj-town-(?:elections|boundaries)-v1\.json)(?:\?.*)?$/,
                priority: 30,
              }),
              // The decade of counts has its own chunk so adding it does not exceed
              // the lookup chunk's size limit. Both remain beside the lazy preview.
              // Outranks town-lookup, which would otherwise take this data as a private dependency.
              capturedGroup({
                name: "town-election-data",
                test: /packages[\\/]content-core[\\/]data[\\/]nj-town-election-trends\.json(?:\?.*)?$/,
                priority: 31,
              }),
              // These groups hold lazy modules that are already shared. A module that the first load
              // imports must stay out of them: one such module brings the whole group, and the
              // content rules behind it, into the first load (#2229). content-records needs those
              // rules, so it stays out of route-shell, which the staff home loads.
              // Route entries that must stay one file are combined in
              // desk-chunk.tsx and profile-chunk.tsx instead, because a dynamic import
              // keeps its own chunk.
              capturedGroup({
                name: "route-shell",
                test: /(?:^|[\\/])(?:admin[\\/]src[\\/](?:routes[\\/]RequireCapability\.tsx|components[\\/](?:ui[\\/](?:Skeleton|AssetImage)|ContentRowThumbnail|EditorSkeleton|PublishedVersionStatus|MediaFavoriteButton)\.tsx|lib[\\/](?:content-status|browse-surface-copy|media-favorites|use-media-favorites|use-media-categories|use-content-sections)\.ts)|packages[\\/]content-core[\\/]src[\\/]author-profiles\.ts)(?:\?.*)?$/,
                priority: 30,
              }),
              capturedGroup({
                name: "editor-private",
                test: /(?:^|[\\/])(?:admin[\\/]src[\\/](?:lib[\\/](?:public-page-block-ownership|editor-bento-events|editor-locks)\.ts|components[\\/](?:EditorLayoutMode|RecordList|PagesDirectory|ContentLibrary|ComponentEditorDialog|NewPostChoice)\.tsx))(?:\?.*)?$/,
                priority: 30,
              }),
              // Page and Home previews grow with public sections. Keep their renderers, and the
              // composition contract they share with the editor, in a sibling of the lazy editor
              // so preview changes do not fill BlockEditor's 500 kB budget. Static imports
              // preserve preview timing and behavior.
              capturedGroup({
                name: "home-preview",
                test: /packages[\\/]content-core[\\/]src[\\/]home-(?:curated-render|editorial-render|rail-render|section-render|(?:donor|newscast)-section|composition)\.ts(?:\?.*)?$/,
                priority: 30,
              }),
              // Page rules that the renderers, the editor and the home source catalogs share.
              // post-slugs stays out: the content model imports it, and capturing it
              // here forms a chunk cycle that leaves the editor contract undefined at boot.
              capturedGroup({
                name: "editor-contract",
                test: /packages[\\/]content-core[\\/]src[\\/](?:home-(?:composition-contract|newsletter-section|newsletter-source|source-catalog|newscast-published)|post-branding|contact-page-fallback)\.ts(?:\?.*)?$/,
                priority: 30,
              }),
              // Keep the shared dataset forms and renderer beside the editor.
              // Static imports preserve figure timing within the existing editor.
              capturedGroup({
                name: "dataset-editor",
                test: /admin[\\/]src[\\/](?:components[\\/](?:InlineDataFigure|Dataset(?:PickerDialog|LibraryDialog|ReleaseFields))\.tsx|lib[\\/]datasets\.ts)(?:\?.*)?$/,
                priority: 30,
              }),
              // The dataset rules without the dataset dialogs. The group leaves the small files it
              // shares with the first load outside, so the first load does not take the rules (#2229).
              // It has the search field that the town lookup shares, or the two chunks import each other.
              capturedGroup({
                name: "dataset-contract",
                test: /packages[\\/]content-core[\\/]src[\\/](?:datasets|data-figure(?:-render)?|dataset-figures|lookup-search-render)\.ts(?:\?.*)?$/,
                priority: 30,
              }),
              // Secondary tabs and infrequent actions share one lazy facade.
              // Keep that graph out of the Images entry. The meaning-search math reaches this
              // group only through the browser-search index re-export, so it is listed here.
              capturedGroup({
                name: "media-secondary",
                test: /packages[\\/]browser-search[\\/]math\.ts$|admin[\\/]src[\\/](?:routes[\\/](?:MediaSecondaryRoutes|SourceMediaLibrary|UgcSubmissionsRoute|VoiceoverLibraryRoute|MediaFavoritesLibrary|MediaCollectionsLibrary|MediaCollectionItems|MediaCollectionSubclips)\.tsx|lib[\\/](?:media-collection-pins(?:-store)?|video-production|transcription-credentials|transcription-options|transcript-workspace|video-editor-exports|video-search-results|ugc-submissions|voiceovers|waveform)\.ts|components[\\/](?:(?:CollectionColorField|VideoProcessingStatus|TranscriptionCredentials|VideoTranscriptVariants|TranscriptEditor|EditorVideoExports|VideoProductionTools|VideoMeaningSearch|VoiceoverPlayer)\.tsx|media[\\/](?:MediaReplaceButton|MediaFullViewer|VideoDetailsInspector|MediaCommentTimeline|RecycleBin)\.tsx))$/,
                priority: 30,
              }),
              // Media helpers that the Images route, the video transfer store, the editor's media
              // picker and the media previews all import. Inside media-preview they made it import
              // chunks that import it back (#1121). This group outranks media-preview's matches.
              capturedGroup({
                name: "media-lib",
                test: /admin[\\/]src[\\/](?:lib[\\/](?:source-media(?:-bulk|-upload)?|upload-collections|wait-for-turn|media-(?:collections|feedback|permalink|query|filters|origin|tags|browse-metadata))\.ts|components[\\/](?:ui[\\/](?:TokenInput|SegmentedControl|Checkbox|Popover)\.tsx|media[\\/](?:UploadTray|MediaPaging)\.tsx|media[\\/]VideoDetailsInspector\.css))$/,
                priority: 25,
              }),
              // Keep recent-media-tags and tokenInputModel outside this UI chunk: the session
              // cache imports them during startup, before route-shell registers its listener.
              // Menu and inspector-width also serve the initial editor shell; grouping them
              // here would pull lazy media and rich-text dependencies into first paint.
              // Image previews stay on the Images path. Secondary-surface styles
              // remain in this existing CSS group.
              capturedGroup({
                name: "media-preview",
                test: /admin[\\/]src[\\/](?:lib[\\/](?:media-(?:permalink|filters|format|origin|display|search|query|paging|selection|tile-actions|grid-keys|hover-facts|collections|tags|tabs|step|quick-look|feedback|comment-time|comment-threads)|source-media(?:-bulk|-upload)?|saved-media-(?:views|view-store)|toolbar-overflow|use-media-(?:display|filter-draft|feedback)|use-(?:saved-media-views|favorite-undo|clear-filter-undo))\.ts|routes[\\/](?:(?:SourceMediaLibrary|UgcSubmissionsRoute|VoiceoverLibraryRoute|MediaCollectionsLibrary)\.css)|components[\\/](?:ui[\\/](?:(?:OverflowToolbar|Checkbox|Popover|SegmentedControl|Chip|HoverCard|Inspector|TokenInput)\.(?:tsx|css))|(?:VideoUploadPanel|MediaCollectionPicker|SourceMediaBulkEditor)\.(?:tsx|css)|(?:TranscriptEditor|VoiceoverPlayer|TranscriptionCredentials|VideoProductionTools|VideoMeaningSearch|VideoProcessingStatus)\.css|media[\\/](?:(?:MediaReplaceButton|MediaFullViewer|VideoDetailsInspector|MediaCommentTimeline|RecycleBin)\.css|(?:MediaDisplayPopover|MediaFilterChips|MediaFilterPopover|MediaSearchField|MediaShortcuts|MediaSortControl|MediaToolbar|MediaPaging|MediaContextMenu|MediaGrid|MediaHoverFacts|MediaTile|MediaRow|SelectionBar|DropOverlay|UploadSheet|UploadTray|CopyMediaLink|MediaBulkInspector|QuickLook|ImageViewer|MediaInspector|MediaPreviewHeaderActions|MediaFeedbackSections|MediaUsageSection|FileHistoryList|MentionTextarea)\.(?:tsx|css))))$/,
                priority: 20,
              }),
              // App and most route surfaces share the small UI primitive module. Keep it out of
              // the entry so the initial authentication graph does not grow when a route gains
              // another primitive import; the browser can fetch this stable module in parallel.
              {
                name: "Primitives",
                test: /admin[\\/]src[\\/]components[\\/]ui[\\/]Primitives\.tsx$/,
                priority: 20,
              },
              // The performance receipt is imported by the entry and by most route surfaces
              // (#1064). Keep it out of the entry for the same reason as the primitives: the
              // initial authentication graph should not grow as instrumentation reaches
              // another call site. It stays on the critical path as a modulepreloaded sibling
              // of the entry, not as a later waterfall request.
              {
                name: "perf-receipts",
                test: /admin[\\/]src[\\/]lib[\\/]perf-receipts\.ts$/,
                priority: 20,
              },
              {
                name: "firebase",
                // Lazy media actions also share the app's initialization module.
                // Keep it with the SDK so first paint still loads one Firebase chunk.
                test: /node_modules[\\/](?:@firebase|firebase)[\\/]|admin[\\/]src[\\/]lib[\\/]firebase\.ts$/,
                priority: 10,
              },
              // React and the router are the other two initial dependencies, and together they
              // were most of the entry chunk: the entry sat 3.5 kB under the 500 kB contract
              // while the application code inside it was a fraction of that, so an ordinary
              // admin change tripped a ceiling it had not caused (#1122). Grouping them as
              // vendor code leaves the entry measuring what it should measure -- the shell,
              // auth screens, and route table this app owns -- and makes the two libraries
              // cacheable across deploys, since their hashes now change only when the
              // dependency does. Both are still static imports of the entry, so the browser
              // preloads them in parallel from index.html and first paint is unchanged.
              // react-router is matched first; the `react` test requires a path separator
              // right after the package name, so the two patterns cannot both claim a module.
              {
                name: "react-router",
                test: /node_modules[\\/]react-router[\\/]/,
                priority: 11,
              },
              {
                name: "react",
                test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
                priority: 10,
              },
              // ProseMirror underlies the TipTap rich-text editor the content route pulls in.
              // Split that family into its own cacheable chunk so the ContentLayout destination
              // stays below Vite's 500 kB warning as the editor grows. Only ProseMirror is
              // grouped: the full rich-text vendor exceeds the cap and must not be one chunk.
              {
                name: "prosemirror",
                test: /node_modules[\\/](?:prosemirror-[a-z-]+|orderedmap|rope-sequence|w3c-keyname)[\\/]/,
                priority: 10,
              },
              // TipTap itself, plus the link autodetection it depends on. The rich-text editor
              // only ever loads with the content destination, but fusing it into that
              // destination's chunk made the content chunk the next thing to reach the cap.
              // As its own chunk it loads alongside the editor from the same route entry
              // (no extra round trip on the editor's critical path) and stops competing with
              // editor application code for the same 500 kB.
              {
                name: "tiptap",
                test: /node_modules[\\/](?:@tiptap[\\/][a-z-]+|linkifyjs)[\\/]/,
                priority: 10,
              },
            ],
          },
        },
      },
    },
  };
});
