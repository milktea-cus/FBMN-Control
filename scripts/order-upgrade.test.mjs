import {test} from 'node:test';
import assert from 'node:assert/strict';
import {upgradeContext,verifyMergedMaintenance} from './order-upgrade-preflight.mjs';
import {upgradeReceipt,verifyActivationReceipt,verifyUpgradeHistory,retainUpgradeCandidate,firstTick} from './order-upgrade.mjs';
import worker,{runSchedule} from '../infra/platform-maintenance/worker.mjs';
const old='70d8402e09cd99091087e6cb14c18b15d4be6f9f',source='a'.repeat(40),controlSha='b'.repeat(40),
 business='cpv_cdlekxuoe0i0bpivj0f5bp44',recovery='cpv_t07avf9o7aurxg5xnyhmlq7d',
 commissioning='cpv_clwfyj20fqn0koq039h5qpvs',id='cps_mzp3zeom4lzm4lze5j4c71y3';
test('upgrade admits only the merged incident PR, exact reviewed current main command',()=>{
 const env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',GITHUB_REPOSITORY_OWNER_ID:'301684921',GITHUB_ACTOR_ID:'301684921',GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'issue_comment',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:controlSha};
 const event={action:'created',repository:{id:1489891113},sender:{id:301684921},comment:{user:{id:301684921},body:'/upgrade fbmn order '+controlSha+' '+source},issue:{number:1,state:'closed',pull_request:{url:'https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1'}}};
 const auth={instance:'fbmn-control',operation:'order-handoff',sourceSha:controlSha,productionAuthorized:false};
 assert.equal(upgradeContext(env,event,auth),source);
 assert.throws(()=>upgradeContext({...env,GITHUB_RUN_ATTEMPT:'2'},event,auth));
 assert.throws(()=>upgradeContext(env,{...event,comment:{...event.comment,body:event.comment.body+' extra'}},auth));
 const repo={id:1487165614},head='c'.repeat(40),pull={number:31,merged:true,state:'closed',merge_commit_sha:source,base:{ref:'main',repo},head:{ref:'fix/connector-request-maintenance',sha:head,repo}};
 const run={id:10,name:'FBMN CI',path:'.github/workflows/ci.yml',event:'pull_request',head_sha:head,head_branch:pull.head.ref,repository:repo,head_repository:repo,status:'completed',conclusion:'success'};
 assert.doesNotThrow(()=>verifyMergedMaintenance(pull,source,{workflow_runs:[run]}));
 for(const wrong of [{...pull,number:30},{...pull,merged:false},{...pull,merge_commit_sha:head}]){
  assert.throws(()=>verifyMergedMaintenance(wrong,source,{workflow_runs:[run]}));
 }
 assert.throws(()=>verifyMergedMaintenance(pull,source,{workflow_runs:[run,{...run,id:11,conclusion:'failure'}]}));
});
test('upgrade preserves exact original activation and admits no unknown active version',()=>{
 assert.doesNotThrow(()=>verifyActivationReceipt({sourceSha:old,recovery,business}));
 assert.throws(()=>verifyActivationReceipt({sourceSha:old,recovery,business:'cpv_other'}));
 const r=upgradeReceipt(null,source),history=[{id:commissioning,status:'stopped'},{id:recovery,status:'stopped'},{id:business,status:'running',serviceId:id}];
 assert.doesNotThrow(()=>verifyUpgradeHistory(history,business,r));
 assert.throws(()=>verifyUpgradeHistory([...history,{id:'cpv_other',status:'running'}],business,r));
 assert.throws(()=>verifyUpgradeHistory(history.slice(1),business,r));
 const next=upgradeReceipt({...r,candidate:'cpv_new'},source);
 assert.doesNotThrow(()=>verifyUpgradeHistory([...history,{id:next.candidate,status:'running'}],next.candidate,next));
 assert.throws(()=>upgradeReceipt({...r,candidate:business},source));
 assert.throws(()=>upgradeReceipt({...next,sourceSha:old},source));
});
test('scheduler only contacts fixed Control and NPP targets, retries read once, no credentials or arbitrary proxy',async()=>{
 const calls=[];
 const r=await runSchedule(async(url,opts)=>{
  calls.push({url,method:opts.method});
  assert.equal(opts.redirect,'manual');assert.equal(opts.body,undefined);assert.equal(opts.headers.Authorization,undefined);
  if(url.endsWith('/readyz'))return calls.length===1?Response.json({error:'service_unavailable'},{status:503}):Response.json({status:'ready'});
  assert.equal(url,'https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build/maintenance/tick');
  return Response.json({status:'synced'});
 });
 assert.deepEqual(calls,[{url:'https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build/readyz',method:'GET'},
  {url:'https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build/readyz',method:'GET'},
  {url:'https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build/maintenance/tick',method:'POST'}]);
 assert.deepEqual(r,{controlReady:true,instances:[{id:'fbmn-order',synced:true}]});
 assert.equal(worker.fetch(new Request('https://fixture.test/?url=https://evil.example')).status,404);
 const failed=await runSchedule(async(url)=>url.endsWith('/readyz')?Response.json({status:'ready'}):Response.json({status:'synced',extra:'untrusted'}));
 assert.equal(failed.instances[0].synced,false);
});
test('first live trigger retries only bounded fixed wake request',async()=>{
 let calls=0;const delays=[];
 const ok=await firstTick(async(url,opts)=>{
  assert.equal(url,'https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build/maintenance/tick');assert.equal(opts.method,'POST');
  return ++calls===1?Response.json({status:'retry'},{status:503}):Response.json({status:'synced'});
 },async ms=>delays.push(ms));
 assert.equal(ok,true);assert.deepEqual(delays,[46000]);
});

test('candidate receipt recovery distinguishes committed write, confirmed absence, and ambiguous state',async()=>{
 const record=upgradeReceipt(null,source),candidate='cpv_created';
 const original={exists:false,record},next={exists:true,record:upgradeReceipt({...record,candidate},source)};
 let actual=original,emitted=[],cleaned=0;
 const opts={read:async()=>actual,emit:id=>emitted.push(id),write:async()=>{actual=next;throw Error('lost response');},cleanup:async()=>{cleaned++;}};
 assert.deepEqual(await retainUpgradeCandidate(record,false,candidate,opts),next);
 assert.deepEqual(emitted,[candidate]);assert.equal(cleaned,0);
 actual=original;emitted=[];
 await assert.rejects(()=>retainUpgradeCandidate(record,false,candidate,{...opts,write:async()=>{throw Error('not written');},cleanup:async x=>{
  assert.deepEqual(x,next.record);cleaned++;
 }}),/upgrade_receipt_write/);
 assert.equal(cleaned,1);assert.deepEqual(emitted,[candidate]);
 actual=original;
 await assert.rejects(()=>retainUpgradeCandidate(record,false,candidate,{...opts,write:async()=>{actual={exists:true,record:upgradeReceipt({...record,candidate:'cpv_other'},source)};}}),/upgrade_receipt_changed/);
 assert.equal(cleaned,1);
 actual=original;let reads=0;
 await assert.rejects(()=>retainUpgradeCandidate(record,false,candidate,{...opts,read:async()=>{if(++reads===2)throw Error('readback unavailable');return original;}}),/readback unavailable/);
 assert.equal(cleaned,1);
});
