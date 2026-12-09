"use strict";
// Staff actions on a source connection (#879): connect, approve, status, pause and resume.
// Election result connections use it now and Boardwalk plugin connections will use it next.
// The caller owns its collection, its config rules, its error type and its audit vocabulary;
// this module owns the baseVersion check, the approval modes, the enabled-connection bound and
// the record of who authorized the connection.
const { AUDIT_COLLECTIONS } = require("./audit");

const CONNECTION_ACTIONS = Object.freeze(["connect", "approve", "status", "pause", "resume"]);
const MAX_ENABLED_CONNECTIONS = 20;
const authorizationActor = (actor) => ({
  uid: actor.uid,
  emailVerified: actor.emailVerified === true,
  authTime: actor.authTime ?? null,
});

async function assertCapacity({ transaction, scope, fail }) {
  const enabled = await transaction.get(scope.where("paused", "==", false).limit(MAX_ENABLED_CONNECTIONS + 1));
  if (enabled.size >= MAX_ENABLED_CONNECTIONS)
    fail(`Pause an existing connection before enabling more than ${MAX_ENABLED_CONNECTIONS}.`, 409);
}

/**
 * Runs one action in a transaction and returns the stored connection.
 * `scope` is the query that the enabled-connection bound counts. `source` supplies:
 * load(transaction) -> context, read before the connection; admit({ transaction, before, context }) for
 * every action; configure({ transaction, before, context }) -> config on connect;
 * connected({ before, config, context, configRevision, version, authorizedConfigRevision, authorizedBy })
 * -> the new record; admitExisting({ transaction, before, context }) for approve, status and resume;
 * approved({ transaction, before, after, context }) -> extra fields for an approval, run before any write
 * so that a source can publish the approved data in the approval transaction;
 * resume({ before, context }); statusKeys(before) -> [raceId, key] entries for status;
 * configuration(after) -> extra fields for the configuration history row; audit({ before, after }) -> admin log entry.
 */
async function mutateSourceConnection({ firestore, actor, request, now, ref, scope, fail, source }) {
  if (!CONNECTION_ACTIONS.includes(request.action)) fail("Choose a connection action.");
  return firestore.runTransaction(async (transaction) => {
    const context = await source.load(transaction);
    const before = (await transaction.get(ref)).data();
    // Name both versions: a client that sends another record's version (the plugin's, for one) sees why.
    const current = before?.version ?? 0;
    if (current !== request.baseVersion) {
      fail(
        before
          ? `This connection is at version ${current}, not ${request.baseVersion}. Reload it before continuing.`
          : `This dataset has no connection yet, so its version is 0, not ${request.baseVersion}. Reload it before continuing.`,
        409,
      );
    }
    await source.admit({ transaction, before, context });
    let after;
    if (request.action === "connect") {
      const config = await source.configure({ transaction, before, context });
      if (!before || before.paused) await assertCapacity({ transaction, scope, fail });
      const configRevision = (before?.configRevision ?? 0) + 1;
      after = source.connected({
        before,
        config,
        context,
        configRevision,
        version: (before?.version ?? 0) + 1,
        authorizedConfigRevision: config.mode === "approve-once" ? null : configRevision,
        authorizedBy: authorizationActor(actor),
      });
    } else {
      if (!before) fail("Connect a source first.", 409);
      if (request.action !== "pause") await source.admitExisting({ transaction, before, context });
      after = { ...before, version: before.version + 1, lease: null, updatedAt: now, updatedBy: actor.uid };
      if (request.action === "pause") {
        after.paused = true;
        after.nextPollAt = null;
      }
      if (request.action === "resume") {
        source.resume({ before, context });
        if (before.paused) await assertCapacity({ transaction, scope, fail });
        after.paused = false;
        after.nextPollAt = 0;
        after.authorizedBy = authorizationActor(actor);
      }
      if (["approve", "status"].includes(request.action)) {
        if (before.paused || !before.pendingData || before.lastHoldReason)
          fail("Wait for a valid source check before approving.", 409);
        if (Date.parse(now) - Date.parse(before.lastSourceSuccessAt) > before.config.maxAgeSeconds * 1000)
          fail("Check fresh source values before approving.", 409);
        after.authorizedBy = authorizationActor(actor);
        after.nextPollAt = 0;
        if (request.action === "approve") {
          if (before.config.mode !== "approve-once") fail("This connection does not use link approval.");
          after.authorizedConfigRevision = before.configRevision;
          Object.assign(after, await source.approved({ transaction, before, after, context }));
        } else {
          if (
            before.config.mode !== "counts-auto" ||
            request.pendingDigest !== before.pendingDigest ||
            !before.pendingStatuses.length
          )
            fail("The pending status changes changed. Review them again.", 409);
          after.statusAuthorizations = {
            ...before.statusAuthorizations,
            ...Object.fromEntries(source.statusKeys(before)),
          };
        }
      }
    }
    if (request.action === "connect")
      transaction.create(ref.collection("configurations").doc(String(after.configRevision)), {
        schemaVersion: 1,
        configRevision: after.configRevision,
        config: after.config,
        ...source.configuration(after),
        authorizedBy: actor.uid,
        configuredAt: now,
      });
    transaction.set(ref, after);
    transaction.create(firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(), source.audit({ before, after }));
    return after;
  });
}

module.exports = { CONNECTION_ACTIONS, MAX_ENABLED_CONNECTIONS, mutateSourceConnection };
