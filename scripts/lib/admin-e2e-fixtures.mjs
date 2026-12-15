import { createRequire } from "node:module";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { ADMIN_E2E_PROJECT_ID } from "./admin-e2e-guard.mjs";

const require = createRequire(import.meta.url);
const { initialPublicDeploymentPointer } = require("../../functions/lib/public-deployment-pointer.js");
const { CAPABILITY_PATH: NO_BUILD_POST_CAPABILITY_PATH } = require("../../functions/lib/no-build-post-ownership.js");
const { ADMISSION_PATH: NO_BUILD_ADMISSION_PATH } = require("../../functions/lib/no-build-post-admission.js");

const FIXTURE_TIMESTAMP = "2026-08-23T12:00:00.000Z";
// The site build the fixture deployment and the build-free Post renderer both name.
const FIXTURE_COMMIT_SHA = "a".repeat(40);

// Boardwalk publishes Posts only through the build-free path since the full-site build was
// retired (#1537). These are the operator records that path reads: Post admission, an active
// public deployment, a serving renderer and a ready publication runtime. No publisher runs in
// the emulator, so the published Post's queue row stays pending.
async function seedBuildFreePostPublication(firestore) {
  await Promise.all([
    firestore.doc(NO_BUILD_ADMISSION_PATH).set({
      schemaVersion: 2,
      revision: 1,
      enabled: true,
      families: { posts: { mode: "all" } },
      backgroundBucket: "admin-e2e-fixture-bucket",
    }),
    firestore.doc("system/publicDeployment").set({
      ...initialPublicDeploymentPointer(),
      activeGeneration: 1,
      activeDeploymentId: "11111111-1111-4111-8111-111111111111",
      activeCommitSha: FIXTURE_COMMIT_SHA,
      lastReservedGeneration: 1,
      newestEligibleGeneration: 1,
      newestEligibleBuildBatchId: "admin-e2e-baseline",
      mediaLifecycleReady: true,
    }),
    firestore.doc(NO_BUILD_POST_CAPABILITY_PATH).set({
      schemaVersion: 2,
      rendererSha: FIXTURE_COMMIT_SHA,
      servingEnabled: true,
      generation: 1,
    }),
    firestore.doc("system/publicDeployment/contexts/public").set({ schemaVersion: 1, revision: 1 }),
    firestore.doc("system/cmsPublicationRuntime").set({
      schemaVersion: 1,
      phase: "ready",
      commitSha: FIXTURE_COMMIT_SHA,
      serializerId: "node-compute-publisher",
      cloud: { phase: "ready", commitSha: FIXTURE_COMMIT_SHA, serializerId: "cloudflare-publisher" },
    }),
  ]);
}

export const ADMIN_E2E_POST_FIXTURE = Object.freeze({
  collection: "cmsPosts",
  documentId: "admin-e2e-draft",
  route: "/content/post/admin-e2e-draft/edit",
  title: "Loopback newsroom fixture",
  editedTitle: "Loopback newsroom edit",
  draftTitle: "Loopback newsroom revision",
  revisionId: "admin-e2e-revision-v1",
  version: 1,
});

export const ADMIN_E2E_IDENTITIES = Object.freeze([
  Object.freeze({
    id: "superAdmin",
    uid: "admin-e2e-super-admin",
    email: "super-admin@admin-e2e.njpbs.invalid",
    displayName: "E2E super admin",
    profile: Object.freeze({ accessTier: "owner" }),
  }),
  Object.freeze({
    id: "sectionEditor",
    uid: "admin-e2e-section-editor",
    email: "section-editor@admin-e2e.njpbs.invalid",
    displayName: "E2E section editor",
    profile: Object.freeze({ accessTier: "publisher" }),
  }),
  Object.freeze({
    id: "pending",
    uid: "admin-e2e-pending",
    email: "pending@admin-e2e.njpbs.invalid",
    displayName: "E2E pending account",
    profile: null,
  }),
]);

const SECTIONS = Object.freeze([
  Object.freeze({
    id: "watch",
    label: "Watch",
    description: "Live, on-demand, schedule and kids pages.",
    order: 1,
  }),
  Object.freeze({
    id: "support",
    label: "Support",
    description: "Membership, giving and Passport pages.",
    order: 2,
  }),
  Object.freeze({
    id: "station",
    label: "Station",
    description: "Home, about and contact pages.",
    order: 3,
  }),
  Object.freeze({
    id: "compliance",
    label: "Compliance",
    description: "Public file, accessibility, EEO and policy pages.",
    order: 4,
  }),
]);

function postFixtureRecord() {
  const editor = ADMIN_E2E_IDENTITIES.find((identity) => identity.id === "sectionEditor");
  return {
    id: ADMIN_E2E_POST_FIXTURE.documentId,
    type: "post",
    title: ADMIN_E2E_POST_FIXTURE.title,
    summary: "A disposable record for the local edit and publish proof.",
    credits: [],
    tags: ["loopback-fixture"],
    blocks: [
      {
        id: "admin-e2e-prose",
        type: "prose",
        order: 0,
        visible: true,
        data: {
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "The saved body is ready to publish." }],
              },
            ],
          },
        },
      },
    ],
    status: "draft",
    section: "watch",
    slug: "loopback-newsroom-fixture",
    previousSlugs: [],
    locale: "en",
    createdBy: editor.uid,
    updatedBy: editor.uid,
    createdAt: FIXTURE_TIMESTAMP,
    updatedAt: FIXTURE_TIMESTAMP,
    version: ADMIN_E2E_POST_FIXTURE.version,
  };
}

function emulatorUrl(host, suffix) {
  return `http://${host}${suffix}`;
}

async function requireDelete(url, fetchFn) {
  const response = await fetchFn(url, { method: "DELETE" });
  if (!response.ok) {
    throw new Error(`Admin E2E reset failed with HTTP ${response.status}.`);
  }
}

export function createFixtureClients() {
  const app = initializeApp({ projectId: ADMIN_E2E_PROJECT_ID }, `admin-e2e-${process.pid}`);
  return {
    app,
    auth: getAuth(app),
    firestore: getFirestore(app),
  };
}

export async function closeFixtureClients(clients) {
  await deleteApp(clients.app);
}

export async function resetFixtureProject({
  authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST,
  firestoreHost = process.env.FIRESTORE_EMULATOR_HOST,
  fetchFn = fetch,
} = {}) {
  await requireDelete(
    emulatorUrl(firestoreHost, `/emulator/v1/projects/${ADMIN_E2E_PROJECT_ID}/databases/(default)/documents`),
    fetchFn,
  );
  await requireDelete(emulatorUrl(authHost, `/emulator/v1/projects/${ADMIN_E2E_PROJECT_ID}/accounts`), fetchFn);
}

export async function seedFixtureProject({ auth, firestore, password }) {
  if (typeof password !== "string" || password.length < 20) {
    throw new Error("Admin E2E requires a strong in-memory password.");
  }

  // Access tiers confer access only after the activation receipt exists.
  await firestore.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
  await seedBuildFreePostPublication(firestore);

  for (const identity of ADMIN_E2E_IDENTITIES) {
    await auth.createUser({
      uid: identity.uid,
      email: identity.email,
      displayName: identity.displayName,
      password,
      emailVerified: true,
    });
    if (identity.profile !== null) {
      await firestore.collection("users").doc(identity.uid).set({
        active: true,
        email: identity.email,
        displayName: identity.displayName,
        accessTier: identity.profile.accessTier,
        createdAt: FIXTURE_TIMESTAMP,
        updatedAt: FIXTURE_TIMESTAMP,
      });
    }
  }

  await Promise.all(
    SECTIONS.map((section) =>
      firestore
        .collection("sections")
        .doc(section.id)
        .set({
          ...section,
          createdAt: FIXTURE_TIMESTAMP,
          createdBy: "system:admin-e2e",
          updatedAt: FIXTURE_TIMESTAMP,
          updatedBy: "system:admin-e2e",
        }),
    ),
  );

  const editor = ADMIN_E2E_IDENTITIES.find((identity) => identity.id === "sectionEditor");
  const post = postFixtureRecord();
  await Promise.all([
    firestore.collection(ADMIN_E2E_POST_FIXTURE.collection).doc(ADMIN_E2E_POST_FIXTURE.documentId).set(post),
    // The version 1 row keeps the original title restorable after publication.
    firestore.collection("cmsVersionHistory").doc(ADMIN_E2E_POST_FIXTURE.revisionId).set({
      collection: ADMIN_E2E_POST_FIXTURE.collection,
      documentId: ADMIN_E2E_POST_FIXTURE.documentId,
      action: "create",
      userId: editor.uid,
      userEmail: editor.email,
      at: FIXTURE_TIMESTAMP,
      before: null,
      after: post,
    }),
  ]);

  return {
    authUsers: ADMIN_E2E_IDENTITIES.length,
    approvedProfiles: ADMIN_E2E_IDENTITIES.filter((identity) => identity.profile !== null).length,
    pendingProfiles: ADMIN_E2E_IDENTITIES.filter((identity) => identity.profile === null).length,
    sections: SECTIONS.length,
    contentRecords: 1,
    versionHistoryRecords: 1,
  };
}

export function assertPostPublicationReceipts({ post, queue, auditRows }) {
  const fixture = ADMIN_E2E_POST_FIXTURE;
  const target = `${fixture.collection}/${fixture.documentId}`;
  if (
    post?.title !== fixture.editedTitle ||
    post?.status !== "published" ||
    // The published snapshot keeps its document fields under metadata.
    post?.published?.metadata?.title !== fixture.editedTitle
  ) {
    throw new Error("Admin E2E publish proof did not find the edited Post.");
  }
  if (typeof post.publishBuildQueueId !== "string" || !post.publishBuildQueueId) {
    throw new Error("Admin E2E publish proof is missing its queue receipt.");
  }
  const changes = Array.isArray(queue?.changes) ? queue.changes : [];
  if (
    queue?.status !== "pending" ||
    queue?.transport !== "post-no-build-v1" ||
    !changes.some((change) => change?.collection === fixture.collection && change?.id === fixture.documentId)
  ) {
    throw new Error("Admin E2E publish proof has an invalid queue row.");
  }
  const publishSnapshotAuditRecords = (Array.isArray(auditRows) ? auditRows : []).filter(
    (row) => row?.action === "cms.publish-snapshot" && row?.target === target,
  ).length;
  if (publishSnapshotAuditRecords < 1) {
    throw new Error("Admin E2E publish proof has no publish audit row.");
  }
  return {
    contentVersion: post.version,
    transport: queue.transport,
    publishSnapshotAuditRecords,
  };
}

export async function provePostPublication({ firestore }) {
  const fixture = ADMIN_E2E_POST_FIXTURE;
  const content = await firestore.collection(fixture.collection).doc(fixture.documentId).get();
  const post = content.exists ? content.data() : null;
  const queueId = post?.publishBuildQueueId;
  const queue =
    typeof queueId === "string" && queueId ? await firestore.collection("cmsPublishQueue").doc(queueId).get() : null;
  const audit = await firestore.collection("admin_logs").get();
  return assertPostPublicationReceipts({
    post,
    queue: queue?.exists ? queue.data() : null,
    auditRows: audit.docs.map((document) => document.data()),
  });
}

export function assertRevisionRestoreReceipts({ post, historyRows, auditRows, publishedVersion }) {
  const fixture = ADMIN_E2E_POST_FIXTURE;
  const target = `${fixture.collection}/${fixture.documentId}`;
  if (
    post?.title !== fixture.title ||
    !Number.isSafeInteger(post?.version) ||
    !Number.isSafeInteger(publishedVersion) ||
    post.version <= publishedVersion
  ) {
    throw new Error("Admin E2E restore proof did not find the restored Post.");
  }
  // Restore replaces only the working copy. The public snapshot stays as published.
  if (post.published?.metadata?.title !== fixture.editedTitle) {
    throw new Error("Admin E2E restore proof changed the published snapshot.");
  }
  const restoreHistoryRecords = (Array.isArray(historyRows) ? historyRows : []).filter(
    (row) =>
      row?.collection === fixture.collection &&
      row?.documentId === fixture.documentId &&
      row?.action === "restore" &&
      row?.sourceRevisionId === fixture.revisionId,
  ).length;
  if (restoreHistoryRecords < 1) {
    throw new Error("Admin E2E restore proof has no restore history row.");
  }
  const restoreAuditRecords = (Array.isArray(auditRows) ? auditRows : []).filter(
    (row) => row?.action === "cms.restore-revision" && row?.target === target,
  ).length;
  if (restoreAuditRecords < 1) {
    throw new Error("Admin E2E restore proof has no restore audit row.");
  }
  return {
    contentVersion: post.version,
    sourceRevisionId: fixture.revisionId,
    restoreHistoryRecords,
    restoreAuditRecords,
  };
}

export async function proveRevisionRestore({ firestore, publishedVersion }) {
  const fixture = ADMIN_E2E_POST_FIXTURE;
  const content = await firestore.collection(fixture.collection).doc(fixture.documentId).get();
  const history = await firestore
    .collection("cmsVersionHistory")
    .where("collection", "==", fixture.collection)
    .where("documentId", "==", fixture.documentId)
    .get();
  const audit = await firestore.collection("admin_logs").get();
  return assertRevisionRestoreReceipts({
    post: content.exists ? content.data() : null,
    historyRows: history.docs.map((document) => document.data()),
    auditRows: audit.docs.map((document) => document.data()),
    publishedVersion,
  });
}

export function editorLockReleased(lock) {
  // The editor writes releasedAt when it leaves the record. Wait for that
  // write before opening the same Post with a new editing session.
  return lock?.releasedAt != null;
}

export async function waitForEditorLockRelease({ firestore, timeoutMs = 30_000 }) {
  const fixture = ADMIN_E2E_POST_FIXTURE;
  const lock = firestore.collection("cmsEditorLocks").doc(`${fixture.collection}:${fixture.documentId}`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snapshot = await lock.get();
    if (editorLockReleased(snapshot.exists ? snapshot.data() : null)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error("Admin E2E editor lock was not released.");
}

export async function proveFixtureProjectEmpty({ auth, firestore }) {
  const users = await auth.listUsers(10);
  const collections = await firestore.listCollections();
  const nonemptyCollections = [];
  for (const collection of collections) {
    const snapshot = await collection.limit(1).get();
    if (!snapshot.empty) nonemptyCollections.push(collection.id);
  }
  if (users.users.length > 0 || nonemptyCollections.length > 0) {
    throw new Error("Admin E2E cleanup proof found remaining emulator data.");
  }
  return { authUsers: 0, firestoreDocuments: 0 };
}
