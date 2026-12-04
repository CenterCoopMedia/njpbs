import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { isolatedFirestore, clearEmulatorFirestore } from '../helpers/emulator-firestore.js';
import { firstInstallScenario, compile } from '../helpers/private-pair-first-install.mjs';
import { installPrivatePublicRelease } from '../../scripts/install-private-public-release.mjs';
import { installPrivatePairPublisher } from '../../scripts/lib/private-pair-publisher-install.mjs';
import { completePrivatePairPublisherInstall } from '../../scripts/lib/private-pair-first-install-completion.mjs';
import { privateInstallLedger } from '../../scripts/lib/public-release-private-install-ledger.mjs';
import { matchesInstalledPublisherIntent, readInstalledPublisherCompletion } from '../../scripts/lib/installed-publisher-pair.mjs';
import { inspectPrivatePairPublisherTarget } from '../../scripts/lib/private-pair-publisher-target.mjs';
import rollout from '../../functions/lib/public-release-pair-rollout.js';

let firestore: ReturnType<typeof isolatedFirestore>;
beforeAll(() => { firestore = isolatedFirestore('installed-publisher-first-install'); });
beforeEach(async () => {
  for (const key of ['FIREBASE_AUTH_EMULATOR_HOST', 'FIREBASE_CONFIG', 'GOOGLE_APPLICATION_CREDENTIALS', 'GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT']) vi.stubEnv(key, undefined);
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`, { method: 'DELETE' }, firestore);
});
afterEach(() => vi.unstubAllEnvs());

async function installed() {
  const current = await firstInstallScenario({ continuationEnabled: true });
  for (let index = 0; index < 2; index++) await installPrivatePairPublisher({ ...current.publisherInput(firestore, index), uploadOnly: true });
  const plan = current.slotPlan(), ledger = privateInstallLedger(firestore);
  const slots = await installPrivatePublicRelease({ plan, ledger, provider: current.provider, compile, dryRun: false });
  for (let index = 0; index < 2; index++) {
    await completePrivatePairPublisherInstall({ firestore, plan: current.intents[index].plan, installPlan: plan,
      readToken: current.readToken, fetchImpl: current.fetchImpl, compile, authorized: true });
    await installPrivatePairPublisher(current.publisherInput(firestore, index));
  }
  return { ...current, pairs: slots.pairs };
}

it('reads both native first-install completions and their exact original slot/ingress receipts', async () => {
  const current = await installed(), writes = current.effects.length;
  for (let index = 0; index < 2; index++) {
    const plan = current.intents[index].plan, pair = current.pairs[index];
    expect(matchesInstalledPublisherIntent(plan, pair)).toBe(true);
    expect((await readInstalledPublisherCompletion({ firestore, plan, pair })).pair).toEqual(pair);
    const target = await inspectPrivatePairPublisherTarget({ firestore, plan, prepared: current.intents[index].prepared,
      readToken: current.readToken, fetchImpl: current.fetchImpl });
    expect(target.pair).toEqual(pair); expect(target.evidence.trigger).toBeDefined();
  }
  expect(current.effects).toHaveLength(writes);
});

it.each(['missing', 'different-pair', 'wrong-plan', 'wrong-owner', 'wrong-ledger', 'rewrite'])(
  'refuses a %s completion', async fault => {
    const current = await installed(), pair = current.pairs[0], plan = current.intents[0].plan;
    const ref = firestore.doc(rollout.publicReleasePairUploadCompletionPath(pair.pairId)), original = (await ref.get()).data()!;
    if (fault === 'missing') await ref.delete();
    let replacement;
    if (fault === 'different-pair') replacement = { ...original, pair: current.pairs[1] };
    if (fault === 'wrong-plan') replacement = { ...original, planDigest: 'f'.repeat(64) };
    if (fault === 'wrong-owner') replacement = { ...original, installation: { ...original.installation, operationId: 'another-original' } };
    if (fault === 'wrong-ledger') replacement = { ...original, installation: { ...original.installation,
      slot: { ...original.installation.slot, planDigest: 'f'.repeat(64) } } };
    if (replacement) { await ref.delete(); await ref.create(replacement); }
    if (fault === 'rewrite') { await ref.set({ ...original, fault: true }); await ref.set(original); }
    const before = current.effects.length;
    await expect(readInstalledPublisherCompletion({ firestore, plan, pair })).rejects.toThrow();
    expect(current.effects).toHaveLength(before);
  });

it('refuses a changed slot UUID or reader receipt in offline installed inputs', async () => {
  const current = await installed(), pair = current.pairs[0], plan = current.intents[0].plan;
  expect(matchesInstalledPublisherIntent(plan, { ...pair, readerReceiptDigest: 'f'.repeat(64) })).toBe(false);
  expect(matchesInstalledPublisherIntent(plan, { ...pair,
    publicWorker: { ...pair.publicWorker, versionId: current.pairs[1].publicWorker.versionId } })).toBe(false);
});
