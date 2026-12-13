import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rolloutContext,reviewedMerge,orderSha} from './invitation-rollout-preflight.mjs';
import {receipt,controlReceipt,orderReceipt,checkHistory,knownReceiptRecovery,verifyReceiptIncidentRun,readReceiptAfterWrite,verifyMissingResolver} from './invitation-rollout.mjs';
import {verifyOrderReadiness} from './order-handoff-probe.mjs';
const sha='a'.repeat(40),owner=301684921,repo='milktea-cus/FBMN-Control';
test('exact invitation rollout command, canonical owner, current source and independent policy proof',()=>{
 const env={GITHUB_REPOSITORY:repo,GITHUB_REPOSITORY_ID:'1489891113',GITHUB_REPOSITORY_OWNER_ID:String(owner),
  GITHUB_ACTOR_ID:String(owner),GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'issue_comment',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:sha};
 const event={action:'created',repository:{id:1489891113,owner:{id:owner}},sender:{id:owner},
  comment:{user:{id:owner},body:'/rollout fbmn invitation '+sha},
  issue:{number:1,state:'closed',pull_request:{url:'https://api.github.com/repos/'+repo+'/pulls/1'}}};
 const auth={instance:'fbmn-control',operation:'invitation-rollout',sourceSha:sha,serviceId:'cps_rzkrr02qigc09kqiezhjf5lz',productionAuthorized:false};
 assert.deepEqual(rolloutContext(env,event,auth),{orderSha,controlSha:sha,pr:42});
 assert.throws(()=>rolloutContext({...env,GITHUB_RUN_ATTEMPT:'2'},event,auth));
 assert.throws(()=>rolloutContext(env,event,{...auth,operation:'order-handoff'}));
 assert.throws(()=>rolloutContext(env,{...event,comment:{...event.comment,body:event.comment.body+' extra'}},auth));
 assert.throws(()=>rolloutContext(env,{...event,issue:{...event.issue,state:'open'}},auth));
 const compatible={...event,comment:{...event.comment,body:'/rollout fbmn control '+sha}};
 assert.deepEqual(rolloutContext(env,compatible,{...auth,operation:'control-rollout'}),{controlSha:sha,controlOnly:true});
 assert.throws(()=>rolloutContext(env,compatible,auth));
 const target='b'.repeat(40),orderCommand={...event,comment:{...event.comment,body:'/rollout fbmn order '+sha+' '+target}};
 assert.deepEqual(rolloutContext(env,orderCommand,{...auth,operation:'order-rollout'}),{controlSha:sha,orderSha:target,orderOnly:true});
 assert.throws(()=>rolloutContext(env,orderCommand,auth));
 assert.throws(()=>rolloutContext(env,{...orderCommand,comment:{...orderCommand.comment,body:orderCommand.comment.body+' extra'}},{...auth,operation:'order-rollout'}));
 assert.throws(()=>rolloutContext(env,{...compatible,comment:{...compatible.comment,body:compatible.comment.body+' extra'}},{...auth,operation:'control-rollout'}));
});
test('only exact merged main PR and latest matching successful CI',()=>{
 const repo={id:1},head='b'.repeat(40),pull={merged:true,state:'closed',merge_commit_sha:sha,
  base:{ref:'main',repo},head:{ref:'feature',sha:head,repo}};
 const run={id:1,name:'CI',path:'.github/workflows/ci.yml',event:'pull_request',head_sha:head,head_branch:'feature',
  repository:repo,head_repository:repo,status:'completed',conclusion:'success'};
 const wf=[['CI',run.path]];
 assert.doesNotThrow(()=>reviewedMerge(pull,sha,1,{workflow_runs:[run]},wf));
 assert.throws(()=>reviewedMerge(pull,sha,1,{workflow_runs:[run,{...run,id:2,conclusion:'failure'}]},wf));
 assert.throws(()=>reviewedMerge({...pull,merged:false},sha,1,{workflow_runs:[run]},wf));
});
test('exact rollout receipt preserves predecessors and rejects unknown active versions',()=>{
 const r=receipt(null,sha),old='cpv_isib2dmgolb7nda8kedbapb7',id='cps_rzkrr02qigc09kqiezhjf5lz';
 const before=[{id:old,status:'running',serviceId:id}];
 assert.doesNotThrow(()=>checkHistory(before,old,id,old,null));
 const next=receipt({...r,controlCandidate:'cpv_new'},sha);
 assert.doesNotThrow(()=>checkHistory([...before,{id:'cpv_new',status:'running',serviceId:id}],old,id,old,next.controlCandidate));
 assert.throws(()=>checkHistory([...before,{id:'cpv_unknown',status:'running'}],old,id,old,next.controlCandidate));
 assert.throws(()=>receipt({...r,orderCandidate:'cpv_new'},sha));
 assert.throws(()=>receipt({...r,controlCandidate:old},sha));
 assert.throws(()=>receipt({...next,orderCandidate:next.controlCandidate},sha));
 assert.throws(()=>receipt(next,'b'.repeat(40)));
});
test('Control-only updates reuse the last verified production candidate and reject unknown active versions',()=>{
 const initialSource='dfaffd0d2497c503c41846e13d20e04abd616584',initial='cpv_dbj4g5k9j5ia6r31rzukrh48',id='cps_rzkrr02qigc09kqiezhjf5lz';
 const first=controlReceipt(null,sha);
 assert.deepEqual(first,{schemaVersion:1,sourceSha:sha,previousSourceSha:initialSource,previousVersion:initial,controlCandidate:null});
 const retained=controlReceipt({...first,controlCandidate:'cpv_new'},sha);
 assert.deepEqual(controlReceipt(retained,sha),retained);
 const next=controlReceipt(retained,'b'.repeat(40));
 assert.equal(next.previousVersion,'cpv_new');
 assert.equal(next.previousSourceSha,sha);
 assert.equal(next.controlCandidate,null);
 const before=[{id:initial,status:'stopped',serviceId:id},{id:'cpv_new',status:'running',serviceId:id}];
 assert.doesNotThrow(()=>checkHistory(before,'cpv_new',id,next.previousVersion,next.controlCandidate));
 assert.throws(()=>checkHistory(before.map(v=>({...v,status:'running'})),'cpv_new',id,next.previousVersion,null));
 assert.throws(()=>controlReceipt({...first,controlCandidate:initial},sha));
 assert.throws(()=>controlReceipt({...first,controlCandidate:'cpv_b86jgis0zj932alnij5ahh94'},sha));
 assert.throws(()=>controlReceipt({...retained,previousVersion:'cpv_unknown'},sha));
 assert.throws(()=>controlReceipt(null,initialSource));
 assert.throws(()=>controlReceipt({...first,controlCandidate:null},sha));
});
test('Order-only updates retain an independent exact predecessor and reject cross-service candidates',()=>{
 const previous='cpv_b86jgis0zj932alnij5ahh94',id='cps_mzp3zeom4lzm4lze5j4c71y3';
 const first=orderReceipt(null,sha);
 assert.deepEqual(first,{schemaVersion:1,sourceSha:sha,previousSourceSha:orderSha,previousVersion:previous,orderCandidate:null,completed:false});
 const retained=orderReceipt({...first,orderCandidate:'cpv_neworder'},sha);
 assert.deepEqual(orderReceipt(retained,sha),retained);
 assert.throws(()=>orderReceipt(retained,'b'.repeat(40)),/rollout_order_incomplete/);
 const completed=orderReceipt({...retained,completed:true},sha);
 assert.deepEqual(orderReceipt(completed,sha),completed);
 const next=orderReceipt(completed,'b'.repeat(40));
 assert.equal(next.previousVersion,'cpv_neworder');assert.equal(next.previousSourceSha,sha);assert.equal(next.orderCandidate,null);
 assert.equal(next.completed,false);
 assert.throws(()=>orderReceipt({...retained,completed:'true'},sha));
 assert.doesNotThrow(()=>checkHistory([{id:previous,status:'stopped',serviceId:id},{id:'cpv_neworder',status:'running',serviceId:id}],
  'cpv_neworder',id,next.previousVersion,null));
 assert.throws(()=>orderReceipt({...first,orderCandidate:'cpv_dbj4g5k9j5ia6r31rzukrh48'},sha));
 assert.throws(()=>orderReceipt({...first,orderCandidate:previous},sha));
 assert.throws(()=>orderReceipt(first,sha));
 assert.throws(()=>orderReceipt(null,orderSha));
 assert.throws(()=>orderReceipt({...retained,previousVersion:'cpv_wrong'},sha));
});
test('active business update requires normal unauthenticated response, not paused commissioning',async()=>{
 const base='https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build',key='b'.repeat(64);
 const request=async(url,options)=>{
  if(url.endsWith('/readyz'))return Response.json({status:'ready'});
  if(url.endsWith('/healthz'))return Response.json({ok:true},{headers:{'x-tando-revision':sha}});
  if(url.endsWith('/api/v1/release-check'))return options.headers.Origin?
   Response.json({revision:sha,webPush:'ready'}):Response.json({error:'forbidden'},{status:403});
  assert.ok(url.endsWith('/api/v1/me'));return Response.json({error:'unauthorized'},{status:401});
 };
 assert.equal((await verifyOrderReadiness({base,mode:'business',key,expectedRevision:sha,expectedAccess:'running'},{request,pause:async()=>{}})).kind,'ready');
 assert.notEqual((await verifyOrderReadiness({base,mode:'business',key,expectedRevision:sha},{request,pause:async()=>{}})).kind,'ready');
});

test('receipt recovery is pinned to the exact previously created Order candidate and failed owner run',()=>{
 const source='8e18c3a7f54e94e3719272e319b5491178cc6870';
 const candidate='cpv_w62yba79ow1r300x2ohn8hie';
 const expected={...orderReceipt(null,source),orderCandidate:candidate};
 assert.deepEqual(knownReceiptRecovery(null,source),expected);
 const {completed:_,...legacy}=expected;
 assert.deepEqual(knownReceiptRecovery(legacy,source),expected);
 for(const raw of [expected,{...expected,completed:true},{...legacy,orderCandidate:'cpv_other'},{...legacy,extra:true},{...legacy,previousVersion:'cpv_other'}])
  assert.equal(knownReceiptRecovery(raw,source),null);
 assert.equal(knownReceiptRecovery(null,sha),null);
 assert.throws(()=>orderReceipt(legacy,source));
 const run={id:49079882618,path:'.github/workflows/invitation-rollout.yml',head_sha:'8b9835d1098172356164be9dd843e369b4014a0d',
  event:'issue_comment',status:'completed',conclusion:'failure',run_attempt:1,head_branch:'main',actor:{id:owner},repository:{id:1489891113}};
 assert.doesNotThrow(()=>verifyReceiptIncidentRun(run));
 for(const patch of [{id:1},{conclusion:'success'},{actor:{id:2}},{head_sha:sha},{run_attempt:2}])
  assert.throws(()=>verifyReceiptIncidentRun({...run,...patch}));
});
test('receipt readback only waits for unchanged predecessor and never masks other records',async()=>{
 const before=null,next={candidate:'cpv_new'},other={candidate:'cpv_other'};
 let i=0;
 assert.deepEqual(await readReceiptAfterWrite(async()=>[++i===1?before:next][0],before,next,async()=>{}),next);
 i=0;
 assert.deepEqual(await readReceiptAfterWrite(async()=>{i++;return other;},before,next,async()=>{}),other);
 assert.equal(i,1);
 i=0;
 assert.equal(await readReceiptAfterWrite(async()=>{i++;return before;},before,next,async()=>{}),before);
 assert.equal(i,3);
});
test('Resolver negative probe only retries transient statuses and still requires 404',async()=>{
 const base='https://resolver.example.invalid',seen=[];let i=0;
 const request=async(url,path,options)=>{assert.equal(url,base);assert.equal(path,'/api/v1/resolve');assert.equal(options.body.protocolVersion,1);return {status:[503,502,404][i++]};};
 assert.equal(await verifyMissingResolver(base,request,async()=>{},x=>seen.push(x.status)),true);
 assert.deepEqual(seen,[503,502,404]);
 i=0;
 assert.equal(await verifyMissingResolver(base,async()=>{i++;return {status:403};},async()=>{}),false);
 assert.equal(i,1);
 assert.equal(await verifyMissingResolver(base,async()=>({status:503}),async()=>{}),false);
});

// The existing rollout must never mutate the schema until the compatible
// candidate is promoted, its receipt retained and live source verified.
test('catalog schema migration runs only after compatible Order promotion',async()=>{
 const {readFileSync}=await import('node:fs');
 const source=readFileSync(new URL('./invitation-rollout.mjs',import.meta.url),'utf8');
 const start=source.indexOf("const t=specs['fbmn-order'];",source.indexOf("if(!orderOnly)await advance('fbmn-control')"));
 assert.ok(start>0);
 const phase=source.slice(start,source.indexOf('const synced=await firstTick()',start));
 assert.ok(phase.indexOf("await advance('fbmn-order')")>=0);
 assert.ok(phase.indexOf("await advance('fbmn-order')")<phase.indexOf("await ensureCatalogUnitPriceSchema"));
 assert.ok(phase.includes('live===record.orderCandidate&&live!==t.previous'));
 assert.ok(phase.includes('recheck:liveCandidate'));
 assert.ok(phase.lastIndexOf('await liveCandidate()')>phase.indexOf('await ensureCatalogUnitPriceSchema'));
});
