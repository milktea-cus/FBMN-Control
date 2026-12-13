import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rolloutContext,reviewedMerge,orderSha} from './invitation-rollout-preflight.mjs';
import {receipt,checkHistory} from './invitation-rollout.mjs';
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
