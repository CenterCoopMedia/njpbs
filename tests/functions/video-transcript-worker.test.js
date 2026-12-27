// Functions test group: unit
import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import nle from '../../functions/lib/video-transcript-nle.js';
import worker from '../../functions/lib/video-transcript-worker.js';
import contract from '../../functions/lib/video-transcript-contract.js';
import alignment from '../../functions/lib/video-transcript-alignment-job.js';
import handlers from '../../functions/video-transcript-worker.js';
import failures from '../../functions/lib/local-transcript-failures.js';
import fallbackPolicy from '../../functions/lib/video-transcript-fallback-policy.js';
const now = 1800000000000;
const id = 'a'.repeat(64);
const source = { id:'video-library', bucket:'originals', prefix:'' };
function store() {
  const input = { objectKey:'outputs/asset/web.mp4',objectVersionId:'web1',sizeBytes:50 };
  const job = { id,assetId:'asset',sourceId:source.id,sourceBucket:source.bucket,sourceObjectKey:'original.mp4',
    sourceObjectVersionId:'v1',sourceSizeBytes:100,input,durationSeconds:60,maxSpeakers:10,
    active:true,provider:'local',phase:'pending',createdAt:new Date(now).toISOString() };
  const asset = { sourceId:source.id,lifecycle:'active',objectKey:'original.mp4',objectVersionId:'v1',sizeBytes:100,
    rendition:{state:'ready',web:input} };
  const rows = new Map([[`${worker.JOBS}/${id}`,job],['mediaSourceAssets/asset',asset]]);
  let tail=Promise.resolve();
  const ref=(collection,name)=>({path:`${collection}/${name}`,id:name,set:async data=>rows.set(`${collection}/${name}`,{...rows.get(`${collection}/${name}`),...data})});
  const snapshot=r=>({id:r.id,ref:r,exists:rows.has(r.path),data:()=>structuredClone(rows.get(r.path))});
  const collection=(name,filters=[])=>({doc:key=>ref(name,key),where:(key,op,value)=>collection(name,[...filters,[key,value]]),
    orderBy:()=>collection(name,filters),limit:()=>collection(name,filters),get:async()=>({docs:[...rows].filter(([path,value])=>path.startsWith(name+'/')&&filters.every(([key,v])=>value[key]===v)).map(([path])=>snapshot({path,id:path.split('/').at(-1)}))})});
  const firestore={collection,runTransaction:fn=>{
    const run=tail.then(async()=>{const writes=[];const result=await fn({get:async r=>r.path?snapshot(r):r.get(),
      update:(r,data)=>writes.push(()=>rows.set(r.path,{...rows.get(r.path),...structuredClone(data)})),
      set:(r,data)=>writes.push(()=>rows.set(r.path,structuredClone(data))),create:(r,data)=>writes.push(()=>rows.set(r.path,structuredClone(data)))});
      writes.forEach(fn=>fn());return result;});tail=run.catch(()=>{});return run;
  }};
  return { rows,firestore,source,now,ref:ref(worker.JOBS,id),get:()=>rows.get(`${worker.JOBS}/${id}`) };
}
async function claimed() {
  const s=store();const job=await worker.claimLocalJob(s);
  return {...s,job,request:{jobId:id,leaseToken:job.localLeaseToken}};
}
const segments=[{startSeconds:0,endSeconds:2,speaker:'spk_0',text:'Hello.'}];
const completeArgs=s=>({...s,request:{...s.request,engineRevision:worker.LOCAL_ENGINE,segments},clock:()=>now,
  assertBillingEnabled:vi.fn(async()=>{}),writeExports:vi.fn(async()=>({'segments.json':'v1',txt:'v2',vtt:'v3'}))});
const workerFile = name => readFileSync(new URL(`../../infrastructure/boardwalk-transcription-worker/${name}`, import.meta.url), 'utf8');
describe('a transcript that repeats one word', () => {
  const said = words => [{ startSeconds: 0, endSeconds: 60, speaker: 'spk_0', text: words.join(' '),
    words: words.map(text => ({ startSeconds: 0, endSeconds: 1, text })) }];
  const finish = (s, segments) => { const args = completeArgs(s); args.request.segments = segments; return { args, done: worker.completeLocalJob(args) }; };
  const ruined = said(Array(40).fill('the'));

  it.each(JSON.parse(workerFile('fixtures/repeated-words.json')))('$name: ruined is $ruined', async sample => {
    const words = Array(sample.repeat).fill([sample.text, ...Array(sample.times).fill(sample.word)].join(' ')).join(' ').trim().split(/\s+/);
    // An old result has the text of a passage and no words.
    for (const segments of [said(words), said(words).map(({ startSeconds, endSeconds, speaker, text }) => ({ startSeconds, endSeconds, speaker, text }))]) {
      const s = await claimed(), { args, done } = finish(s, segments);
      if (sample.ruined) await expect(done).rejects.toMatchObject({ status: 409 });
      else await done;
      expect(args.writeExports).toHaveBeenCalledTimes(sample.ruined ? 0 : 1);
      expect(s.get().phase).toBe(sample.ruined ? 'pending' : 'ready');
    }
  });

  it('gets three tries on the only worker, then fails without a transcript', async () => {
    const s = store(); s.get().requestedProvider = 'local';
    for (const count of [1, 2, 3]) {
      const job = await worker.claimLocalJob(s);
      await expect(finish({ ...s, job, fallbackEnabled: true, request: { jobId: id, leaseToken: job.localLeaseToken } }, ruined).done).rejects.toMatchObject({ status: 409 });
      expect(s.get()).toMatchObject({ localFailureCount: count, active: count < 3 });
    }
    expect(s.get()).toMatchObject({ phase: 'needs_reconciliation', errorCode: 'repeated_words', provider: 'local' });
    expect(s.get().outputs).toBeUndefined();
  });

  it('has the same limits in the worker and here', () => {
    const limits = source => ['REPEATED_WORD_SHARE', 'MIN_REPEATED_WORDS'].map(name => source.match(new RegExp(`^(?:const )?${name} = ([\\d.]+);?$`, 'm'))?.[1]);
    const here = limits(readFileSync(new URL('../../functions/lib/video-transcript-worker.js', import.meta.url), 'utf8'));
    expect(here).toEqual(['0.5', '30']);
    expect(limits(workerFile('worker.py'))).toEqual(here);
  });

  it('has the same length of a lease in the worker and here', () => {
    expect(Number(workerFile('worker.py').match(/^LEASE_SECONDS = (\d+)$/m)?.[1]) * 1000).toBe(worker.LEASE_MS);
    expect(Number(workerFile('worker.py').match(/^MAX_SOUNDS = (\d+)$/m)?.[1])).toBe(worker.MAX_SOUNDS);
  });
});
describe('a transcript with a phrase that still loops', () => {
  it.each([[undefined, false], [0, false], [12, true]])('has %s looped words: doubtful is %s', async (loopedWords, doubtful) => {
    const s = await claimed(), args = completeArgs(s);
    args.request = worker.parseWorkerRequest('complete', { ...args.request, ...(loopedWords === undefined ? {} : { loopedWords }) });
    await worker.completeLocalJob(args);
    expect(s.get()).toMatchObject({ phase: 'ready', loopedWords: loopedWords ?? 0, doubtful });
    expect(contract.transcriptSummary(s.get()).loopedWords).toBe(doubtful ? loopedWords : undefined);
    expect(contract.transcriptSummary({ ...s.get(), editRevision: 1, reviewedRevision: 1 })).not.toHaveProperty('loopedWords');
  });
  it.each([-1, 1.5, '12', null])('refuses %s as a number of looped words', loopedWords => {
    expect(() => worker.parseWorkerRequest('complete', { jobId: id, leaseToken: '1'.repeat(36), engineRevision: worker.LOCAL_ENGINE, segments, loopedWords })).toThrow();
  });
});
describe('local transcript worker leases and fallback',()=>{
  it('retires a stale source before waiting for its audio input',async()=>{
    const s=store();s.rows.get('mediaSourceAssets/asset').lifecycle='deleted';
    expect(await worker.claimLocalJob({...s,audioRequired:true})).toBeNull();
    expect(s.get()).toMatchObject({active:false,phase:'stale',errorCode:'source_unavailable'});
  });
  it('claims exactly one job and recovers a lost claim response without another lease',async()=>{
    const s=store();const [one,two]=await Promise.all([worker.claimLocalJob(s),worker.claimLocalJob(s)]);
    expect(one.localLeaseToken).toBe(two.localLeaseToken);
    expect(one.localLeaseUntil).toBe(now+120000);
  });
  it('does not claim transcription while the shared GPU slot has an alignment lease',async()=>{
    const s=store();s.rows.set(`${worker.WORKERS}/node-gpu-b`,{kind:'alignment',jobId:'b'.repeat(64),leaseUntil:now+120000});
    expect(await worker.claimLocalJob(s)).toBeNull();
    expect(s.get().localLeaseToken).toBeUndefined();
  });
  it('renews a valid lease and rejects stale tokens and out-of-range progress',async()=>{
    const s=await claimed();await worker.heartbeatLocalJob({...s,now:now+30000,request:{...s.request,stage:'transcribing',processedSeconds:10}});
    expect(s.get().localLeaseUntil).toBe(now+150000);
    await expect(worker.heartbeatLocalJob({...s,request:{...s.request,leaseToken:'wrong',stage:'diarizing'}})).rejects.toMatchObject({status:409});
    await expect(worker.heartbeatLocalJob({...s,request:{...s.request,stage:'diarizing',processedSeconds:61}})).rejects.toMatchObject({status:400});
  });
  it('keeps healthy busy worker queues local but falls back once after outage',async()=>{
    const s=store();s.rows.set(`${worker.WORKERS}/node-gpu-b`,{lastSeenAt:now+150000,jobId:'other',leaseUntil:now+270000});
    expect(await worker.routeLocalFallback({...s,now:now+180000,fallbackEnabled:true})).toBe(false);
    expect(s.get().provider).toBe('local');
    await Promise.all([worker.routeLocalFallback({...s,now:now+460000,fallbackEnabled:true}),worker.routeLocalFallback({...s,now:now+460000,fallbackEnabled:true})]);
    expect(s.get()).toMatchObject({provider:'amazon-transcribe',phase:'pending',fallbackReason:'local_worker_unavailable'});
  });
  it('revokes expired lease before fallback and rejects late completion',async()=>{
    const s=await claimed();await worker.routeLocalFallback({...s,now:now+120001,fallbackEnabled:true});
    const args=completeArgs(s);await expect(worker.completeLocalJob(args)).rejects.toMatchObject({status:409});
    expect(args.writeExports).not.toHaveBeenCalled();
  });
  it('commits once and acknowledges repeated completion without another write',async()=>{
    const s=await claimed();const args=completeArgs(s);
    await worker.completeLocalJob(args);await worker.completeLocalJob(args);
    expect(args.writeExports).toHaveBeenCalledTimes(1);expect(s.get()).toMatchObject({phase:'ready',totalSegments:1,active:false});
  });
  it('does not attach output if fallback wins during the S3 write',async()=>{
    const s=await claimed();const args=completeArgs(s);
    args.writeExports=vi.fn(async()=>{await worker.routeLocalFallback({...s,now:now+120001,fallbackEnabled:true});return {txt:'orphan'};});
    await expect(worker.completeLocalJob(args)).rejects.toMatchObject({status:409});expect(s.get().outputs).toBeUndefined();
  });
  it('does not attach output if the source is deleted during storage work',async()=>{
    const s=await claimed();const args=completeArgs(s);
    args.writeExports=vi.fn(async()=>{s.rows.get('mediaSourceAssets/asset').lifecycle='deleted';return {txt:'orphan'};});
    await expect(worker.completeLocalJob(args)).rejects.toMatchObject({status:409});expect(s.get().outputs).toBeUndefined();
  });
  it('rejects replaced viewing-copy versions before writing results',async()=>{
    const s=await claimed();s.rows.get('mediaSourceAssets/asset').rendition.web={...s.job.input,objectVersionId:'replacement'};
    const args=completeArgs(s);await expect(worker.completeLocalJob(args)).rejects.toMatchObject({status:409});expect(args.writeExports).not.toHaveBeenCalled();
  });
  it('honors disabled fallback and billing stops without committing',async()=>{
    const s=await claimed();const args=completeArgs(s);args.assertBillingEnabled=async()=>{throw Error('blocked');};
    await expect(worker.completeLocalJob(args)).rejects.toThrow('blocked');expect(args.writeExports).not.toHaveBeenCalled();
    await worker.failLocalJob({...s,fallbackEnabled:false,request:{...s.request,errorCode:'local_processing_failed'}});
    expect(s.get()).toMatchObject({phase:'needs_reconciliation',active:false,provider:'local'});
    expect(s.get().cleanupWriterSettlement).toEqual({ provider: 'local', jobId: id, workerId: 'node-gpu-b', status: 'FAILED',
      attemptId: createHash('sha256').update(s.job.localLeaseToken).digest('hex'), at: new Date(now).toISOString() });
    expect(s.get().cleanupWriterSettlement).not.toHaveProperty('leaseToken');
  });
  it('never records a terminal receipt merely because a local lease expired', async () => {
    const s = await claimed();
    s.get().localFailureCount = 2;
    await worker.routeLocalFallback({ ...s, now: now + 120001, fallbackEnabled: false });
    expect(s.get()).toMatchObject({ phase: 'needs_reconciliation', active: false });
    expect(s.get().cleanupWriterSettlement).toBeUndefined();
  });
  it('keeps a local-only request queued while the worker is away',async()=>{
    const s=store();Object.assign(s.get(),{requestedProvider:'local',processingStage:'queued'});
    expect(await worker.routeLocalFallback({...s,now:now+86400000,fallbackEnabled:true})).toBe(false);
    expect(s.get()).toMatchObject({provider:'local',phase:'pending',active:true,processingStage:'queued'});
    expect((await worker.claimLocalJob({...s,now:now+86400000})).id).toBe(id);
  });
  it('queues a local-only request again when the worker stops during it, up to the failure limit',async()=>{
    const s=store();s.get().requestedProvider='local';let at=now;
    for(const count of [1,2]) {
      const old=(await worker.claimLocalJob({...s,now:at})).localLeaseToken;at+=120001;
      expect(await worker.routeLocalFallback({...s,now:at,fallbackEnabled:true})).toBe(false);
      expect(s.get()).toMatchObject({provider:'local',phase:'pending',active:true,processingStage:'queued',localFailureCount:count});
      await expect(worker.heartbeatLocalJob({...s,now:at,request:{jobId:id,leaseToken:old,stage:'diarizing'}})).rejects.toMatchObject({status:409});
    }
    await worker.claimLocalJob({...s,now:at});
    expect(await worker.routeLocalFallback({...s,now:at+120001,fallbackEnabled:true})).toBe(false);
    expect(s.get()).toMatchObject({provider:'local',phase:'needs_reconciliation',active:false,errorCode:'local_worker_unavailable'});
  });
  it('bounds normalized transcript times, speaker IDs, fields and empty silence',()=>{
    const s=store();expect(worker.validateSegments([],s.get())).toEqual([]);
    for(const patch of [{endSeconds:Infinity},{endSeconds:61},{startSeconds:-1},{speaker:'spk_99'},{text:'bad\u0000'},{url:'https://evil.invalid'}]) {
      expect(()=>worker.validateSegments([{...segments[0],...patch}],s.get())).toThrow();
    }
    expect(()=>worker.validateSegments([segments[0],{...segments[0],startSeconds:-1}],s.get())).toThrow();
  });
  it('preserves bounded word timing and explicit uncertain or overlapping speech', () => {
    const s = store();
    const segment = { startSeconds: 1, endSeconds: 2, speaker: 'unknown', text: 'Hello',
      speakerUncertain: true, overlappingSpeech: true, words: [{startSeconds: 1, endSeconds: 2, text: 'Hello'}] };
    expect(worker.validateSegments([segment], s.get())).toEqual([segment]);
    for (const patch of [{speakerUncertain: false}, {overlappingSpeech: 'yes'},
      {words: [{startSeconds: 0, endSeconds: 2, text: 'Hello'}]},
      {words: [{startSeconds: 1, endSeconds: 3, text: 'Hello'}]},
      {words: [{startSeconds: 1, endSeconds: 2, text: 'Hello', confidence: 1.1}]},
      {words: [{startSeconds: 1, endSeconds: 2, text: 'Hello', url: 'private'}]}]) {
      expect(() => worker.validateSegments([{...segment, ...patch}], s.get())).toThrow();
    }
  });
  it('normalizes small EOF overruns into timings accepted by both editing exports', () => {
    const job = {...store().get(), editRevision:0};
    const segment = {startSeconds:59.8,endSeconds:60.05,speaker:'spk_0',text:'End.',
      words:[{startSeconds:59.8,endSeconds:60.05,text:'End.'}]};
    const result = worker.validateSegments([segment],job);
    expect(result[0].endSeconds).toBe(60);expect(result[0].words[0].endSeconds).toBe(60);
    expect(segment.endSeconds).toBe(60.05);expect(segment.words[0].endSeconds).toBe(60.05);
    expect(nle.avidMarkers(result,job,{frameRate:'30/1',frameOffset:0})).toContain('out 60.000s');
    expect(nle.premiereTranscript(result,job).segments[0].words[0].duration).toBeCloseTo(0.2);
    for (const invalid of [
      {...segment,startSeconds:60.01},
      {...segment,endSeconds:60.101},
      {...segment,words:[{startSeconds:60.01,endSeconds:60.05,text:'End.'}]},
    ]) expect(()=>worker.validateSegments([invalid],job)).toThrow();
  });
  it('rejects missing credentials before configuration, storage or payload parsing',async()=>{
    const configFn=vi.fn();const readAuth=vi.fn();const handler=handlers.createWorkerHandler('claim',{readAuth,configFn});
    const res={set(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await handler({method:'POST',headers:{},body:{url:'invalid'}},res);
    expect(res.code).toBe(401);expect(configFn).not.toHaveBeenCalled();expect(readAuth).not.toHaveBeenCalled();
  });
  it('requires enabled matching worker token digest and supports immediate revocation',async()=>{
    const token='a'.repeat(48);const tokenSha256=createHash('sha256').update(token).digest('hex');
    for(const auth of [{enabled:false,workerId:'node-gpu-b',tokenSha256},{enabled:true,workerId:'other',tokenSha256},
      {enabled:true,workerId:'node-gpu-b',tokenSha256:'0'.repeat(64)},{enabled:true,workerId:'node-gpu-b',tokenSha256}]) {
      const configFn=vi.fn(()=>({enabled:false}));const handler=handlers.createWorkerHandler('claim',{readAuth:async()=>auth,configFn});
      const res={set(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
      await handler({method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:{}},res);
      const valid=auth.enabled&&auth.workerId==='node-gpu-b'&&auth.tokenSha256===tokenSha256;
      expect(res.code).toBe(valid?503:401);expect(JSON.stringify(res.body)).not.toContain(token);
      expect(configFn.mock.calls.length).toBe(valid?1:0);
    }
  });

  it('knows each worker by its own token, and refuses a disabled, unnamed or shared one',async()=>{
    const hash=value=>createHash('sha256').update(value.repeat(48)).digest('hex');
    const entry=(workerId,value,extra={})=>({workerId,tokenSha256:hash(value),enabled:true,rank:1,...extra});
    const auth={enabled:true,workerId:'node-gpu-b',tokenSha256:hash('a'),rank:3,
      workers:[entry('node-c','c'),entry('node-d','d',{enabled:false}),entry('Bad id','e'),entry('node-f','f'),entry('node-g','f'),entry('node-h','h',{rank:'1'})]};
    const call=async(value,body={},record=auth)=>{
      const s=store();const handler=handlers.createWorkerHandler('claim',{firestore:s.firestore,readAuth:async()=>record,configFn:()=>({enabled:true,localEnabled:true,source}),
        assertBillingEnabledFn:async()=>{},processor:{signInput:async()=>({url:'https://example.invalid/x',storage:'s3'})}});
      const res={set(){},status(code){this.code=code;return this;},json(value){this.body=value;return this;}};
      await handler({method:'POST',headers:{authorization:`Bearer ${value.repeat(48)}`,'content-type':'application/json'},body},res);
      return {code:res.code,job:res.body.job?.id,workerId:s.get().workerId,slots:[...s.rows].filter(([path])=>path.startsWith(worker.WORKERS)).map(([path,slot])=>[path.split('/')[1],slot.rank,slot.busy])};
    };
    expect(await call('a')).toEqual({code:200,job:id,workerId:'node-gpu-b',slots:[['node-gpu-b',3,undefined]]});
    expect(await call('c')).toEqual({code:200,job:id,workerId:'node-c',slots:[['node-c',1,undefined]]});
    expect(await call('c',{busy:true})).toEqual({code:200,job:undefined,workerId:undefined,slots:[['node-c',1,true]]});
    expect((await call('c',{busy:'yes'})).code).toBe(400);
    for(const value of ['b','d','e','f','h']) expect((await call(value)).code).toBe(401);
    expect((await call('c',{},{...auth,enabled:false})).code).toBe(401);
  });
  it('answers an idle claim from two queries, stays alive, and finds a job from the moment it exists',async()=>{
    const s=store();const job=s.get();s.rows.delete(s.ref.path);
    const slot=`${worker.WORKERS}/${worker.WORKER_ID}`;const token='a'.repeat(48);
    const processor={prepareLocalInputs:vi.fn(),signInput:async()=>({url:'https://example.invalid/x'})};
    const run=vi.spyOn(s.firestore,'runTransaction');
    const handler=handlers.createWorkerHandler('claim',{firestore:s.firestore,clock:()=>now,processor,assertBillingEnabledFn:async()=>{},
      readAuth:async()=>({enabled:true,workerId:worker.WORKER_ID,tokenSha256:createHash('sha256').update(token).digest('hex')}),
      configFn:()=>({enabled:true,localEnabled:true,source})});
    const claim=async(body={})=>{const res={set(){},status(code){this.code=code;return this;},json(value){this.body=value;return this;}};
      await handler({method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body},res);return res.body;};
    expect(await claim({busy:true})).toEqual({success:true,job:null,retryAfterSeconds:30});
    expect(s.rows.get(slot)).toEqual({rank:0,lastSeenAt:now,busy:true});
    await claim();
    expect(s.rows.get(slot).busy).toBe(false);
    expect(run).not.toHaveBeenCalled();expect(processor.prepareLocalInputs).not.toHaveBeenCalled();
    s.rows.set('mediaSourceTranscriptAlignmentJobs/x',{active:true});
    await claim();
    expect(processor.prepareLocalInputs).toHaveBeenCalledOnce();
    s.rows.delete('mediaSourceTranscriptAlignmentJobs/x');s.rows.set(s.ref.path,job);
    expect((await claim()).job.id).toBe(id);
  });
  it('holds a new-policy local failure for ElevenLabs admission before Amazon',async()=>{
    const s=await claimed();
    s.get().processingPolicy=fallbackPolicy.PAID_FALLBACK_POLICY;
    await worker.failLocalJob({...s,fallbackEnabled:true,request:{...s.request,errorCode:'local_processing_failed'}});
    expect(s.get().paidFallbackState).toBe('pending');
    expect(s.get().localLeaseToken).toBeNull();
  });
  it('holds an expired new-policy local request for ElevenLabs admission',async()=>{
    const s=store();
    s.get().processingPolicy=fallbackPolicy.PAID_FALLBACK_POLICY;
    s.get().createdAt=new Date(now-10*60*1000).toISOString();
    await worker.routeLocalFallback({...s,fallbackEnabled:true});
    expect(s.get().paidFallbackState).toBe('pending');
  });
  it('pins only the first committed output under concurrent duplicate completion',async()=>{
    const s=await claimed();const args=completeArgs(s);let writes=0;
    args.writeExports=async()=>({txt:`version${++writes}`});
    await Promise.all([worker.completeLocalJob(args),worker.completeLocalJob(args)]);
    expect(writes).toBe(2);expect(s.get().outputs).toEqual({txt:'version1'});
    s.get().editRevision=2;s.get().editedOutputs={txt:'staff-edit'};
    await worker.completeLocalJob(args);expect(writes).toBe(2);expect(s.get().editedOutputs).toEqual({txt:'staff-edit'});
  });
  it('checks billing before acquiring a local lease or signing private input',async()=>{
    const s=store();const token='a'.repeat(48);const signInput=vi.fn();
    const handler=handlers.createWorkerHandler('claim',{firestore:s.firestore,readAuth:async()=>({enabled:true,workerId:'node-gpu-b',tokenSha256:createHash('sha256').update(token).digest('hex')}),
      configFn:()=>({enabled:true,localEnabled:true,source}),processor:{signInput},assertBillingEnabledFn:async()=>{throw Error('private billing reason');}});
    const res={set(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await handler({method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:{}},res);
    expect(res.code).toBe(503);expect(signInput).not.toHaveBeenCalled();expect(s.get().localLeaseToken).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('private billing reason');
  });

  it.each([[{storage:'private-r2'},'private-r2'],[{},'s3']])('keeps the storage that the worker reads from: %j',async(delivery,expected)=>{
    const s=store();const token='a'.repeat(48);const input={url:'https://input.example.test/private',...delivery};
    const handler=handlers.createWorkerHandler('claim',{firestore:s.firestore,readAuth:async()=>({enabled:true,workerId:'node-gpu-b',tokenSha256:createHash('sha256').update(token).digest('hex')}),
      configFn:()=>({enabled:true,localEnabled:true,source}),processor:{signInput:async()=>input},assertBillingEnabledFn:async()=>{},clock:()=>now});
    const res={set(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await handler({method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:{}},res);
    expect(res.code).toBe(200);expect(res.body.job.input).toEqual(input);
    expect(s.get().localInputStorage).toBe(expected);expect(JSON.stringify(s.get())).not.toContain(input.url);
  });
  it.each([['keeps the known names of the video with the job',async()=>['Ada Example'],['Ada Example']],
    ['gives the job when the names cannot be read',async()=>{throw Error('private');},[]]])('%s',async(_name,namesFn,expected)=>{
    const s=store();const token='a'.repeat(48);
    const handler=handlers.createWorkerHandler('claim',{firestore:s.firestore,readAuth:async()=>({enabled:true,workerId:'node-gpu-b',tokenSha256:createHash('sha256').update(token).digest('hex')}),
      configFn:()=>({enabled:true,localEnabled:true,source}),processor:{signInput:async()=>({url:'https://input.example.test/private'})},
      assertBillingEnabledFn:async()=>{},clock:()=>now,namesFn,log:{warn:()=>{}}});
    const res={set(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await handler({method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:{}},res);
    expect(res.code).toBe(200);expect(s.get().knownNames).toEqual(expected);
  });
  it('keeps how a finished transcript spells the names of its video',async()=>{
    const s=await claimed();s.rows.get('mediaSourceAssets/asset').description='Then Ada Example speaks.';
    const args=completeArgs(s);args.request.segments=[{...segments[0],text:'We met Ada Exampel.'}];
    await worker.completeLocalJob(args);
    expect(s.get().nameSpelling).toEqual({right:0,close:1,absent:0});
    expect([...s.rows.keys()].filter(path=>path.startsWith('mediaTranscriptNames/month-'))).toHaveLength(1);
  });
  it('routes an alignment heartbeat through the existing authenticated worker endpoint',async()=>{
    const token='a'.repeat(48);const heartbeat=vi.fn(async()=>({leaseUntil:now+120000}));
    const alignmentJobs={...alignment,heartbeatAlignmentJob:heartbeat};
    const handler=handlers.createWorkerHandler('heartbeat',{readAuth:async()=>({enabled:true,workerId:'node-gpu-b',tokenSha256:createHash('sha256').update(token).digest('hex')}),
      configFn:()=>({enabled:true,localEnabled:true,alignmentEnabled:true,alignmentModelRepository:alignment.MODEL_REPOSITORY,
        alignmentModelRevision:alignment.MODEL_REVISION,alignmentCacheSha256:'c'.repeat(64),source}),alignment:alignmentJobs});
    const res={set(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    const body={kind:'alignment',jobId:id,leaseToken:'12345678-1234-1234-1234-123456789abc',stage:'aligning'};
    await handler({method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body},res);
    expect(res.code).toBe(200);expect(res.body).toMatchObject({success:true,leaseUntil:now+120000});
    expect(heartbeat).toHaveBeenCalledOnce();
  });

});

describe('a run of local transcription failures', () => {
  const runRow = s => s.rows.get(`${failures.FAILURES}/node-gpu-b`);
  function threeJobs() {
    const s = store();
    for (const key of ['b', 'c', 'd']) {
      const jobId = key.repeat(64);
      s.rows.set(`${worker.JOBS}/${jobId}`, { ...s.get(), id: jobId, assetId: `asset-${key}` });
      s.rows.set(`mediaSourceAssets/asset-${key}`, s.rows.get('mediaSourceAssets/asset'));
    }
    s.get().active = false;
    return s;
  }
  async function claim(s, at = now) {
    const job = await worker.claimLocalJob({ ...s, now: at });
    return { jobId: job.id, leaseToken: job.localLeaseToken };
  }
  const fail = async (s, errorCode = 'local_input_failed') =>
    worker.failLocalJob({ ...s, fallbackEnabled: true, request: { ...await claim(s), errorCode } });
  function reports(s, openIssue = vi.fn(async () => {})) {
    const log = { error: vi.fn() };
    return { openIssue, log, check: (time = now) => failures.reportLocalTranscriptFailures({ ...s, openIssue, log, now: () => time }) };
  }

  it('opens one issue when one worker fails three different recordings', async () => {
    const s = threeJobs(), { openIssue, check } = reports(s);
    await fail(s); await fail(s); await check();
    expect(openIssue).not.toHaveBeenCalled();
    await fail(s); await Promise.all([check(), check()]); await check(now + 3_600_000);
    expect(openIssue).toHaveBeenCalledTimes(1);
    const [issue] = openIssue.mock.calls[0];
    expect(issue).toMatchObject({ id: `transcription-node-gpu-b-${now}`, title: 'Transcription worker node-gpu-b failed 3 recordings in a row' });
    expect(issue.body).toContain('`local_input_failed`');
    expect(issue.body).toContain('`bbbbbbbbbbbb`');
  });

  it('counts one recording that stops the worker again and again only once', async () => {
    const s = store(), { openIssue, check } = reports(s);
    s.get().requestedProvider = 'local';
    for (let at = now; at < now + 3 * 120_001; at += 120_001) {
      await claim(s, at);
      await worker.routeLocalFallback({ ...s, now: at + 120_001, fallbackEnabled: true });
    }
    expect(s.get()).toMatchObject({ active: false, localFailureCount: 3 });
    expect(runRow(s)).toMatchObject({ recordings: [{ assetId: 'asset', jobId: id }], errorCode: 'worker_stopped' });
    await check(now + 600_000);
    expect(openIssue).not.toHaveBeenCalled();
  });

  it('counts one recording that staff request again and again only once', async () => {
    const s = threeJobs(), { openIssue, check } = reports(s);
    for (const key of ['b', 'c', 'd']) s.rows.get(`${worker.JOBS}/${key.repeat(64)}`).assetId = 'asset';
    await fail(s); await fail(s); await fail(s); await check();
    expect(runRow(s).recordings).toEqual([{ assetId: 'asset', jobId: 'd'.repeat(64) }]);
    expect(openIssue).not.toHaveBeenCalled();
  });

  it('ends the run at a finished transcript, so the next run opens its own issue', async () => {
    const s = threeJobs(), { openIssue, check } = reports(s);
    await fail(s); await fail(s);
    await worker.completeLocalJob(completeArgs({ ...s, request: await claim(s) }));
    expect(runRow(s).recordings).toEqual([]);
    for (const key of ['b', 'c', 'd']) s.rows.set(`${worker.JOBS}/${key.repeat(64)}`, { ...store().get(), id: key.repeat(64), assetId: `asset-${key}` });
    await fail(s); await fail(s); await check();
    expect(openIssue).not.toHaveBeenCalled();
    await fail(s); await check();
    expect(openIssue).toHaveBeenCalledTimes(1);
  });

  it('tries a failed request again after five minutes and logs no provider text', async () => {
    const s = threeJobs();
    const { openIssue, log, check } = reports(s, vi.fn().mockRejectedValueOnce(new Error('secret address')).mockResolvedValue());
    await fail(s); await fail(s); await fail(s);
    await check(); await check(now + 299_999);
    expect(openIssue).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('secret');
    await check(now + 300_000); await check(now + 900_000);
    expect(openIssue).toHaveBeenCalledTimes(2);
  });

  it('keeps the issue for a new run that starts while the old one is reported', async () => {
    const s = threeJobs();
    const { check } = reports(s, vi.fn(async () => {
      s.rows.set(`${failures.FAILURES}/node-gpu-b`, { ...runRow(s), recordings: [{ assetId: 'new', jobId: 'new' }], startedAt: now + 1, retryAt: 0 });
    }));
    await fail(s); await fail(s); await fail(s); await check();
    expect(runRow(s)).toMatchObject({ recordings: [{ assetId: 'new', jobId: 'new' }], reportedAt: null });
  });
});
