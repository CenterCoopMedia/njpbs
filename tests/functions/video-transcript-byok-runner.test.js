// Functions test group: unit
import { describe, it, expect } from "vitest";
import runner from "../../functions/lib/video-transcript-byok-runner.js";
import jobs from "../../functions/lib/video-transcript-byok-job.js";
import api from "../../functions/video-transcript-byok.js";
import credentials from "../../functions/lib/video-transcription-credentials.js";
import { source, actor, now, setup } from "./video-transcript-byok-fixtures.js";

async function prepared(overrides={}){
 const args=setup();let time=now;const {job}=await api.admit(args);const counts={posts:0,exports:0};const secret=Buffer.from('test-key-value-1234');let spool=null;
 const receipt={key:`transcripts/results/${job.id}.attempt.normalized.json`,versionId:'v1',sha256:'a'.repeat(64),identityHash:'b'.repeat(64)};
 const storage={prepareInput:async()=>({input:{},cleanup:async()=>{}}),persistSpool:async()=>{spool={receipt,segments:[],inputSha256:'c'.repeat(64)};return receipt;},recoverSpool:async()=>spool,finalizeExports:async()=>{counts.exports++;return {outputs:{'segments.json':'v1',txt:'v2',vtt:'v3'},totalSegments:0};},...overrides.storage};
 const deps={firestore:args.firestore,source,renditionBucket:'renditions',clock:()=>time,storage,getAuthUser:async()=>({uid:'staff',disabled:false,tokensValidAfterTime:new Date(0).toISOString()}),loadCredential:async()=>({key:secret,revision:1,keyVersion:'1'}),transcribe:async()=>{counts.posts++;return {};},...overrides};deps.storage=storage;
 for(const [key,value]of args.rows)if(key.startsWith('mediaTranscriptionCredentials/'))value.keyVersion='1';
 return {...args,job,counts,secret,storage,deps,run:runner.createByokRunner(deps),advance:ms=>{time+=ms;},spool:()=>spool};
}

async function completedProviderFixture() {
 const s = await prepared();
 const identity = { transcriptionId: 'completed-transcript', inputSha256: 'c'.repeat(64) };
 const lookups = [], keys = [];
 s.deps.loadCredential = async () => {
  const key = Buffer.from('synthetic-provider-key');
  keys.push(key);
  return { key, revision: 1, keyVersion: '1' };
 };
 s.deps.transcribe = async (_input, _key, _settings, options) => {
  s.counts.posts++;
  await options.recordCompleted(identity);
  throw Error('normalization refused completed words');
 };
 s.deps.retrieveTranscript = async (actual, _key, settings) => {
  lookups.push({ actual, settings });
  return { ...identity, model: jobs.MODEL, segments: [] };
 };
 return { ...s, identity, lookups, keys, run: runner.createByokRunner(s.deps),
  row: () => s.rows.get(`${jobs.COLLECTION}/${s.job.id}`) };
}

describe('injected BYOK runner',()=>{
 it('leaves the runner lease untouched while every job has a future deadline', async () => {
  const s = await prepared();
  const path = `${jobs.COLLECTION}/${s.job.id}`;
  s.rows.get(path).leaseUntil = now + 60000;
  for (let index = 0; index < 20; index++) {
   s.rows.set(`${jobs.COLLECTION}/000-${index}`, { provider: jobs.PROVIDER, active: true, leaseUntil: now + 120000 });
  }
  expect(await s.run()).toEqual({ outcome: 'idle' });
  expect(s.rows.has(runner.RUNNER_PATH)).toBe(false);

  s.advance(60000);
  expect(await s.run()).toEqual({ outcome: 'ready' });
  expect(s.counts.posts).toBe(1);
 });

 it('advances past a full page of deferred jobs without taking the runner lease', async () => {
  const s = await prepared();
  for (let index = 0; index < 20; index++) {
   s.rows.set(`${jobs.COLLECTION}/000-${index}`, { provider: jobs.PROVIDER, active: true,
    leaseUntil: 0, nextAttemptAt: now + 60000 });
  }
  expect(await s.run()).toEqual({ outcome: 'idle' });
  expect(s.rows.get(runner.RUNNER_PATH)).toMatchObject({ after: '000-9', afterLeaseUntil: 0, leaseUntil: 0 });
  expect(await s.run()).toEqual({ outcome: 'ready' });
  expect(s.counts.posts).toBe(1);
 });

 it('holds operator canaries from the scheduler and steps only the named job',async()=>{
  const s=await prepared();
  s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`).operatorCanaryId='a'.repeat(64);
  expect(await s.run()).toEqual({outcome:'idle'});
  expect(s.counts.posts).toBe(0);
  const only=runner.createByokRunner({...s.deps,onlyJobId:s.job.id});
  expect(await only()).toEqual({outcome:'ready'});
  expect(await only()).toEqual({outcome:'idle'});
  expect(s.counts.posts).toBe(1);
 });
 it('consumes once, writes cached result and clears slot',async()=>{const s=await prepared();expect(await s.run()).toEqual({outcome:'ready'});expect(s.counts.posts).toBe(1);expect(s.counts.exports).toBe(1);expect(s.secret.every(x=>x===0)).toBe(true);expect(await s.run()).toEqual({outcome:'idle'});const refs=api.budgetRefs(s.firestore,'staff','2026-09-15');expect(s.rows.get(refs.global.path)).toMatchObject({reservedSubmissions:0,consumedSubmissions:1});});
 it('serializes concurrent global runners',async()=>{const s=await prepared();const results=await Promise.all([s.run(),s.run()]);expect(results.map(x=>x.outcome).sort()).toEqual(['busy','ready']);expect(s.counts.posts).toBe(1);});
 it.each(['revoked','viewer','source','credential','billing'])('rejects %s before provider dispatch and releases budget',async(kind)=>{const s=await prepared();if(kind==='viewer')s.rows.get('users/staff').accessTier='viewer';if(kind==='revoked')s.deps.getAuthUser=async()=>({uid:'staff',disabled:true});if(kind==='source')s.rows.get('mediaSourceAssets/asset').lifecycle='deleted';if(kind==='credential')for(const [key,value]of s.rows)if(key.startsWith('mediaTranscriptionCredentials/'))value.revision=2;if(kind==='billing')s.rows.set('system/billing',{disabled:true});expect(await runner.createByokRunner(s.deps)()).toEqual({outcome:'rejected_before_submission'});expect(s.counts.posts).toBe(0);const refs=api.budgetRefs(s.firestore,'staff','2026-09-15');expect(s.rows.get(refs.global.path)).toMatchObject({reservedSubmissions:0,consumedSubmissions:0});});
 it('does not discard paid output after credential rotation',async()=>{const s=await prepared();s.deps.transcribe=async()=>{s.counts.posts++;for(const [key,value]of s.rows)if(key.startsWith('mediaTranscriptionCredentials/'))value.revision=2;return {};};expect(await runner.createByokRunner(s.deps)()).toEqual({outcome:'ready'});});
 it('recovers exact spool after lost receipt without a second provider POST',async()=>{const s=await prepared();const persist=s.storage.persistSpool;s.storage.persistSpool=async(...args)=>{await persist(...args);throw Error('connection lost after put');};expect(await s.run()).toEqual({outcome:'recovery_pending'});s.advance(721000);expect(await s.run()).toEqual({outcome:'ready'});expect(s.counts.posts).toBe(1);});
 it.each(['normalization failure', 'lost identity write response', 'a denied unpinned spool read'])('recovers the original completed attempt after %s', async reason => {
  const s = await completedProviderFixture();
  if (reason === 'lost identity write response') {
   const transact = s.firestore.runTransaction;
   let lost = false;
   s.firestore.runTransaction = async fn => {
    const value = await transact(fn);
    if (!lost && s.row().completedResponse) {
     lost = true;
     throw Error('identity commit reply lost');
    }
    return value;
   };
  }
  if (reason === 'a denied unpinned spool read') {
   const recover = s.storage.recoverSpool;
   s.storage.recoverSpool = (...args) => {
    if (!args[2] && !s.spool()) throw Object.assign(Error('storage denied'), { code: 'byok_storage_unavailable', unpinnedReadDenied: true });
    return recover(...args);
   };
  }
  expect(await s.run()).toEqual({ outcome: 'recovery_pending' });
  const attemptId = s.row().attemptId;
  expect(s.row().completedResponse).toEqual({ ...s.identity, attemptId });
  s.advance(721000);
  expect(await s.run()).toEqual({ outcome: 'ready' });
  expect(await s.run()).toEqual({ outcome: 'idle' });
  expect(s.lookups).toEqual([{ actual: { ...s.identity, attemptId }, settings: { durationSeconds: 60, maxSpeakers: 10 } }]);
  expect(s.row()).toMatchObject({ attemptId, phase: 'ready', budgetReservation: { state: 'consumed' } });
  expect(s.counts).toEqual({ posts: 1, exports: 1 });
  expect(s.keys.every(key => key.every(byte => byte === 0))).toBe(true);
  const refs = api.budgetRefs(s.firestore, 'staff', '2026-09-15');
  expect(s.rows.get(refs.global.path)).toMatchObject({ consumedSubmissions: 1, reservedSubmissions: 0 });
 });
 it('preserves the uncertainty of a denied unpinned spool if provider lookup cannot recover it', async () => {
  const s = await completedProviderFixture();
  s.storage.recoverSpool = async () => {
   throw Object.assign(Error('storage denied'), { code: 'byok_storage_unavailable', unpinnedReadDenied: true });
  };
  s.deps.retrieveTranscript = async () => { throw Object.assign(Error('unknown transcript'), { code: 'elevenlabs_result_invalid' }); };
  const run = runner.createByokRunner(s.deps);
  expect(await run()).toEqual({ outcome: 'recovery_pending' });
  s.advance(721000);
  await expect(run()).rejects.toThrow('storage denied');
  expect(s.row()).toMatchObject({ phase: 'running', active: true, recoveryAttempts: 1 });
  expect(s.row()).not.toHaveProperty('spoolReceipt');
  expect(s.counts).toEqual({ posts: 1, exports: 0 });
 });
 it('recovers already submitted output after its requester becomes a Viewer', async () => {
  const s = await completedProviderFixture();
  expect(await s.run()).toEqual({ outcome: 'recovery_pending' });
  s.rows.get('users/staff').accessTier = 'viewer';
  s.advance(721000);
  expect(await s.run()).toEqual({ outcome: 'ready' });
  expect(s.counts.posts).toBe(1);
 });
 it.each(['attempt', 'credential', 'requester', 'source', 'billing'])('refuses provider recovery after a changed %s', async changed => {
  const s = await completedProviderFixture();
  expect(await s.run()).toEqual({ outcome: 'recovery_pending' });
  if (changed === 'attempt') s.row().completedResponse.attemptId = 'another-attempt';
  if (changed === 'credential') {
   const expected = credentials.credentialIdentity(actor, { scope: 'organization', provider: 'elevenlabs' });
   s.rows.get(`${credentials.CREDENTIAL_COLLECTION}/${expected.id}`).revision++;
  }
  if (changed === 'requester') s.rows.get('users/staff').active = false;
  if (changed === 'source') s.rows.get('mediaSourceAssets/asset').lifecycle = 'deleted';
  if (changed === 'billing') s.rows.set('system/billing', { disabled: true });
  s.advance(721000);
  expect(await s.run()).toEqual({ outcome: 'needs_reconciliation' });
  expect(s.lookups).toEqual([]);
  expect(s.counts).toEqual({ posts: 1, exports: 0 });
  expect(s.keys).toHaveLength(1);
 });
 it('spools usable output when the completed identity write fails before commit', async () => {
  const s = await completedProviderFixture();
  const transact = s.firestore.runTransaction;
  s.firestore.runTransaction = fn => transact(tx => fn({ ...tx, update(ref, value) {
   if (Object.hasOwn(value, 'completedResponse')) throw Object.assign(Error('temporary write failure'), { code: 14 });
   tx.update(ref, value);
  } }));
  s.deps.transcribe = async (_input, _key, _settings, options) => {
   s.counts.posts++;
   await options.recordCompleted(s.identity);
   return { ...s.identity, model: jobs.MODEL, segments: [] };
  };
  expect(await runner.createByokRunner(s.deps)()).toEqual({ outcome: 'ready' });
  expect(s.row()).not.toHaveProperty('completedResponse');
  expect(s.row()).toMatchObject({ spoolReceipt: { versionId: 'v1' }, budgetReservation: { state: 'consumed' } });
  expect(s.counts).toEqual({ posts: 1, exports: 1 });
  expect(s.lookups).toEqual([]);
 });
 it('marks missing spool uncertain after expired intent without replay',async()=>{const s=await prepared({transcribe:async()=>{throw Error('timeout');}});expect(await s.run()).toEqual({outcome:'recovery_pending'});s.advance(721000);expect(await s.run()).toEqual({outcome:'needs_reconciliation'});expect(s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`)).toMatchObject({errorCode:'elevenlabs_submission_uncertain'});expect(await s.run()).toEqual({outcome:'idle'});});
 it.each(['byok_storage_receipt_invalid', 'byok_storage_result_invalid', 'byok_storage_identity_invalid', 'byok_storage_result_too_large'])('settles %s once through the original attempt without another paid submission', async(code)=>{
  const s=await prepared({storage:{recoverSpool:async()=>{throw Object.assign(Error('private storage detail'),{code});}}});
  expect(await s.run()).toEqual({outcome:'recovery_pending'});
  const row=()=>s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`); const attempt=row().attemptId;
  s.advance(721000);
  expect(await s.run()).toEqual({outcome:'needs_reconciliation'});
  expect(row()).toMatchObject({active:false,phase:'needs_reconciliation',attemptId:attempt,errorCode:'byok_spool_invalid',leaseOwner:null,leaseUntil:0});
  expect(await s.run()).toEqual({outcome:'idle'});expect(s.counts.posts).toBe(1);expect(s.counts.exports).toBe(0);
  const refs=api.budgetRefs(s.firestore,'staff','2026-09-15');expect(s.rows.get(refs.global.path)).toMatchObject({reservedSubmissions:0,consumedSubmissions:1});
 });
 it('settles a definitively missing pinned result without dropping its receipt or original attempt',async()=>{
  const s=await prepared({storage:{finalizeExports:async()=>{throw Error('lost export response');}}});
  expect(await s.run()).toEqual({outcome:'recovery_pending'});
  const row=()=>s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`);const receipt=row().spoolReceipt;const attempt=row().attemptId;
  s.storage.recoverSpool=async()=>{throw Object.assign(Error('private storage detail'),{code:'byok_storage_spool_missing'});};s.advance(721000);
  expect(await s.run()).toEqual({outcome:'needs_reconciliation'});
  expect(row()).toMatchObject({active:false,phase:'needs_reconciliation',attemptId:attempt,spoolReceipt:receipt,errorCode:'byok_spool_missing'});
  expect(await s.run()).toEqual({outcome:'idle'});expect(s.counts.posts).toBe(1);
 });
 it('keeps transient spool reads recoverable and accepts the later exact result without resubmitting',async()=>{
  const s=await prepared();const recover=s.storage.recoverSpool;let unavailable=true;
  s.storage.recoverSpool=async(...args)=>{if(unavailable)throw Object.assign(Error('private storage detail'),{code:'byok_storage_unavailable'});return recover(...args);};
  expect(await s.run()).toEqual({outcome:'recovery_pending'});s.advance(721000);
  await expect(s.run()).rejects.toThrow('private storage detail');
  expect(s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`)).toMatchObject({active:true,phase:'running',recoveryAttempts:1});
  unavailable=false;s.advance(721000);expect(await s.run()).toEqual({outcome:'ready'});expect(s.counts.posts).toBe(1);
 });
 it('reports lease loss instead of settling an absent spool under another owner',async()=>{
  const s=await prepared({transcribe:async()=>{throw Error('uncertain submission');}});
  expect(await s.run()).toEqual({outcome:'recovery_pending'});s.advance(721000);
  s.storage.recoverSpool=async()=>{s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`).leaseOwner='another-owner';return null;};
  expect(await s.run()).toEqual({outcome:'lease_lost'});
  expect(s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`)).toMatchObject({active:true,phase:'running',leaseOwner:'another-owner'});
 });
 it('does not repeat settlement or submission after a lost missing-spool settlement response',async()=>{
  const s=await prepared({storage:{persistSpool:async()=>{throw Error('uncertain output');}}});
  expect(await s.run()).toEqual({outcome:'recovery_pending'});s.advance(721000);
  const transact=s.firestore.runTransaction;let lost=false;
  s.firestore.runTransaction=async fn=>{const result=await transact(fn);if(!lost&&s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`).phase==='needs_reconciliation'){lost=true;throw Error('lost settlement response');}return result;};
  await expect(s.run()).rejects.toThrow('lost settlement response');
  expect(s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`)).toMatchObject({active:false,phase:'needs_reconciliation',errorCode:'elevenlabs_submission_uncertain'});
  expect(await s.run()).toEqual({outcome:'idle'});expect(s.counts.posts).toBe(1);
  const refs=api.budgetRefs(s.firestore,'staff','2026-09-15');expect(s.rows.get(refs.global.path)).toMatchObject({reservedSubmissions:0,consumedSubmissions:1});
 });
 it('bounds failed output recovery attempts',async()=>{const s=await prepared({storage:{finalizeExports:async()=>{throw Error('unavailable');}}});expect(await s.run()).toEqual({outcome:'recovery_pending'});for(let i=0;i<3;i++){s.advance(721000);await expect(s.run()).rejects.toThrow('unavailable');}s.advance(721000);await s.run();expect(s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`)).toMatchObject({active:false,phase:'needs_reconciliation'});expect(s.counts.posts).toBe(1);});
 it('retains paid spool and consumed budget if source access changes before publication',async()=>{
  const s=await prepared();s.deps.transcribe=async()=>{s.counts.posts++;s.rows.get('mediaSourceAssets/asset').lifecycle='deleted';return {};};
  expect(await runner.createByokRunner(s.deps)()).toEqual({outcome:'needs_reconciliation'});
  expect(s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`)).toMatchObject({active:false,phase:'needs_reconciliation',spoolReceipt:{versionId:'v1'}});
  expect(s.counts.exports).toBe(0);const refs=api.budgetRefs(s.firestore,'staff','2026-09-15');expect(s.rows.get(refs.global.path).consumedSubmissions).toBe(1);
 });

 it('bounds transient preparation retries without consuming or duplicating reservations',async()=>{
  const s=await prepared({storage:{prepareInput:async()=>{throw Error('temporary storage failure');}}});
  expect(await s.run()).toEqual({outcome:'preparation_retry_pending'});expect(await s.run()).toEqual({outcome:'idle'});
  s.advance(61000);expect(await s.run()).toEqual({outcome:'preparation_retry_pending'});
  s.advance(121000);expect(await s.run()).toEqual({outcome:'rejected_before_submission'});
  expect(s.counts.posts).toBe(0);const refs=api.budgetRefs(s.firestore,'staff','2026-09-15');expect(s.rows.get(refs.global.path)).toMatchObject({reservedSubmissions:0,consumedSubmissions:0});
 });
 it('sweeps past twenty waiting jobs without starving an eligible request',async()=>{
  const s=await prepared();for(let i=1;i<=20;i++){const id=i.toString(16).padStart(64,'0');s.rows.set(`mediaSourceTranscriptJobs/${id}`,{...s.job,id,nextAttemptAt:now+86400000});}
  expect(await s.run()).toEqual({outcome:'idle'});expect(await s.run()).toEqual({outcome:'ready'});expect(s.counts.posts).toBe(1);
 });

 it.each(['auth','firestore'])('retries an initial transient %s failure on the same cached reservation',async(kind)=>{
  const s=await prepared();let unavailable=true;
  if(kind==='auth')s.deps.getAuthUser=async()=>{if(unavailable)throw Object.assign(Error('temporary auth failure'),{code:'auth/internal-error'});return {uid:'staff',disabled:false};};
  else {const transact=s.firestore.runTransaction;s.firestore.runTransaction=fn=>transact(tx=>fn({...tx,get:async ref=>{if(unavailable&&ref.path==='users/staff')throw Object.assign(Error('temporary database failure'),{code:14});return tx.get(ref);}}));}
  const run=runner.createByokRunner(s.deps);
  expect(await run()).toEqual({outcome:'preparation_retry_pending'});
  unavailable=false;const cached=await api.admit(s);expect(cached.cached).toBe(true);expect(cached.job).toMatchObject({active:true,phase:'pending',preparationFailures:1});
  expect(s.counts.posts).toBe(0);expect(await run()).toEqual({outcome:'idle'});
  const refs=api.budgetRefs(s.firestore,'staff','2026-09-15');expect(s.rows.get(refs.global.path)).toMatchObject({reservedSubmissions:1,consumedSubmissions:0});
  unavailable=false;s.advance(61000);expect(await run()).toEqual({outcome:'ready'});expect(s.counts.posts).toBe(1);
 });
 it('treats a confirmed missing Auth user as a terminal denial',async()=>{
  const s=await prepared({getAuthUser:async()=>{throw Object.assign(Error('missing'),{code:'auth/user-not-found'});}});
  expect(await s.run()).toEqual({outcome:'rejected_before_submission'});
  expect(s.rows.get(`mediaSourceTranscriptJobs/${s.job.id}`)).toMatchObject({active:false,phase:'failed'});expect(s.counts.posts).toBe(0);
 });

});
