import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {classifyLiveLogs,auditLive,verifyAuditContext,selectAuditTargets,readAuditReceipt} from './order-live-audit.mjs';
const token='a'.repeat(64);
test('audit log classification emits fixed counts, not bodies, identifiers or credentials',()=>{
 const raw=[{type:'log',text:'Control Connector unavailable; persistent NPP state retained '+token},
 {type:'log',text:'HRANA_PROTO_ERROR ETIMEDOUT '+token},{type:'terminal',kind:'end'}].map(JSON.stringify).join('\n');
 const result=classifyLiveLogs(raw);
 assert.equal(result.kind,'classified');assert.equal(result.records,2);
 assert.equal(result.counts.connectorUnavailable,1);assert.equal(result.counts.dbTransport,1);
 assert.equal(result.counts.timeout,0);assert.ok(!JSON.stringify(result).includes(token));
 assert.equal(classifyLiveLogs(raw,true).kind,'incomplete');
 assert.equal(classifyLiveLogs(JSON.stringify({type:'terminal',kind:'error',message:token})).kind,'provider_error');
});
const ids={order:'cps_mzp3zeom4lzm4lze5j4c71y3',control:'cps_rzkrr02qigc09kqiezhjf5lz'};
const live={order:'cpv_cdlekxuoe0i0bpivj0f5bp44',control:'cpv_isib2dmgolb7nda8kedbapb7'};
const project={order:'proj_ljz0slruw02mndemnp92loz2',control:'proj_efbzvt9xba8c7om7od49smet'};
const ok=value=>({isOk:()=>true,value});
function sdk(){
 return {showApp:async({appId})=>{const role=appId===ids.order?'order':'control';return ok({id:ids[role],projectId:project[role],name:'fbmn-'+role,region:'ap-southeast-1',latestDeploymentId:live[role],appEndpointDomain:ids[role].slice(4)+'.sin.prisma.build'});},
  showDeployment:async({deploymentId})=>ok({id:deploymentId,serviceId:deploymentId===live.order?ids.order:ids.control,status:'running',envVars:{private:token}})};
}
test('audit probes only exact pinned live targets, bounded quiet interval, no writes or public credentials',async()=>{
 let orderReady=0;const pauses=[],events=[],calls={order:[],control:[]};
 const request=async(url,opts)=>{
  assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');
  if(url.startsWith('https://api.prisma.io/v1/deployments/')){
   assert.ok(Object.values(live).some(v=>url==='https://api.prisma.io/v1/deployments/'+v+'/logs'));
   assert.equal(opts.headers.Authorization,'Bearer '+token);
   return new Response('{"type":"terminal","kind":"end"}\n');
  }
  const u=new URL(url),role=u.hostname.startsWith(ids.order.slice(4))?'order':'control';
  assert.equal(u.origin,'https://'+ids[role].slice(4)+'.sin.prisma.build');
  assert.equal(opts.headers.Authorization,undefined);
  calls[role].push(u.pathname);
  if(u.pathname==='/readyz'){
   if(role==='order'&&++orderReady===2)return Response.json({status:'not_ready'},{status:503});
   return Response.json({status:'ready'});
  }
  return Response.json({status:'ok'},{headers:{'x-tando-revision':'70d8402e09cd99091087e6cb14c18b15d4be6f9f'}});
 };
 const r=await auditLive({sdk:sdk(),token,request,pause:async ms=>pauses.push(ms),emit:v=>events.push(v)});
 assert.deepEqual(pauses,[100000]);
 assert.deepEqual(calls.order,['/readyz','/healthz','/readyz','/readyz','/healthz']);
 assert.deepEqual(calls.control,['/readyz','/health','/readyz','/readyz','/health']);
 assert.equal(r.rounds[1].items[0].readiness.kind,'not_ready');
 assert.equal(r.rounds[1].items[0].readiness.status,503);
 assert.equal(r.rounds[1].items[0].followUp.kind,'ready');
 assert.equal(r.rounds[1].items[0].followUp.status,200);
 assert.equal(r.rounds[0].items[0].health.revisionMatches,true);
 assert.ok(!JSON.stringify(events).includes(token));
 const bad=sdk();bad.showDeployment=async()=>ok({id:live.order,serviceId:'cps_wrong'});
 await assert.rejects(()=>auditLive({sdk:bad,token,request:()=>{throw Error('unexpected HTTP');}}),/audit_deployment/);
});
test('historical audit remains isolated and retired Order production entrypoints are absent',()=>{
 const workflows=new URL('../.github/workflows/',import.meta.url);
 const workflow=readFileSync(new URL('order-first-npp.yml',workflows),'utf8');
 const jobs=workflow.split('\njobs:\n')[1];
 assert.ok(jobs);
 assert.deepEqual([...jobs.matchAll(/^  ([a-z-]+):$/gm)].map(x=>x[1]),['audit']);
 assert.match(jobs,/group: fbmn-order-live-audit\n/);
 assert.doesNotMatch(jobs,/group: fbmn-first-schema\n/);
 assert.match(jobs,/format\('\/audit fbmn order \{0\}'/);
 assert.doesNotMatch(jobs,/\/prepare fbmn order|\/activate fbmn order|\/upgrade fbmn order/);
 assert.equal(existsSync(new URL('order-catalog-import.yml',workflows)),false);
 assert.equal(existsSync(new URL('order-credential-handoff.yml',workflows)),false);
 const rollout=readFileSync(new URL('invitation-rollout.yml',workflows),'utf8');
 assert.match(rollout,/format\('\/rollout fbmn control \{0\}'/);
 assert.match(rollout,/group: fbmn-first-schema\n/);
 assert.doesNotMatch(rollout,/\/rollout fbmn (?:order|invitation)|repository: milktea-cus\/FBMN-Order|FBMN_ORDER_CONTROL_WRAP_KEY/);
 assert.match(rollout,/FBMN_RESOLVER_WRITER_TOKEN/);
 assert.match(rollout,/FBMN_RESOLVER_READER_TOKEN/);
 const directory=readFileSync(new URL('./resolver-directory-rollout.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(directory,/fbmn-order/);
 assert.match(directory,/name!=='fbmn-control'\|\|permission==='read-only'&&expiry==='1h'/);
});
test('incident command requires exact owner, closed bootstrap PR, main and first attempt',()=>{
 const sha='a'.repeat(40),env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',GITHUB_REPOSITORY_OWNER_ID:'301684921',GITHUB_ACTOR_ID:'301684921',GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'issue_comment',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:sha};
 const event={action:'created',repository:{id:1489891113},sender:{id:301684921},comment:{body:'/audit fbmn order '+sha,user:{id:301684921}},issue:{number:1,state:'closed',pull_request:{url:'https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1'}}};
 assert.doesNotThrow(()=>verifyAuditContext(env,event));
 assert.throws(()=>verifyAuditContext({...env,GITHUB_RUN_ATTEMPT:'2'},event));
 assert.throws(()=>verifyAuditContext(env,{...event,comment:{...event.comment,body:'/activate fbmn order '+sha}}));
});

test('audit follows only the exact protected maintenance candidate when it is live',async()=>{
 const candidate='cpv_candidate',sourceSha='b'.repeat(40);
 const receipt={schemaVersion:1,sourceSha,predecessor:live.order,candidate};
 const original=sdk(),originalShow=original.showApp;
 original.showApp=async args=>{const app=await originalShow(args);return args.appId===ids.order?ok({...app.value,latestDeploymentId:candidate}):app;};
 original.listDeployments=async()=>ok([{id:'cpv_clwfyj20fqn0koq039h5qpvs',status:'stopped'},{id:'cpv_t07avf9o7aurxg5xnyhmlq7d',status:'stopped'},
  {id:live.order,status:'stopped'},{id:candidate,status:'running'}]);
 const targets=await selectAuditTargets(original,receipt);
 assert.equal(targets[0].live,candidate);assert.equal(targets[0].revision,sourceSha);
 await assert.rejects(()=>selectAuditTargets(original,{...receipt,candidate:'cpv_unknown'}),/audit_deployment/);
});
test('audit receipt readback uses fixed GitHub targets, rejects stale main and unreviewed source',async()=>{
 const sha='a'.repeat(40),sourceSha='b'.repeat(40),env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',GITHUB_REPOSITORY_OWNER_ID:'301684921',GITHUB_ACTOR_ID:'301684921',GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'issue_comment',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:sha,FBMN_GITHUB_CONFIG_TOKEN:token};
 const event={action:'created',repository:{id:1489891113},sender:{id:301684921},comment:{body:'/audit fbmn order '+sha,user:{id:301684921}},issue:{number:1,state:'closed',pull_request:{url:'https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1'}}};
 const receipt={schemaVersion:1,sourceSha,predecessor:live.order,candidate:'cpv_candidate'};
 let present=true,main=sha,merge=sourceSha;
 const request=async(url,opts)=>{
  assert.ok(url.startsWith('https://api.github.com/repos/milktea-cus/FBMN-'));assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');assert.equal(opts.headers.Authorization,'Bearer '+token);
  if(url.endsWith('/branches/main'))return Response.json({commit:{sha:main}});
  if(url.endsWith('/FBMN_ORDER_ACTIVATION_RECEIPT'))return Response.json({name:'FBMN_ORDER_ACTIVATION_RECEIPT',value:JSON.stringify({sourceSha:'70d8402e09cd99091087e6cb14c18b15d4be6f9f',recovery:'cpv_t07avf9o7aurxg5xnyhmlq7d',business:live.order})});
  if(url.endsWith('/FBMN_ORDER_MAINTENANCE_RECEIPT'))return present?Response.json({name:'FBMN_ORDER_MAINTENANCE_RECEIPT',value:JSON.stringify(receipt)}):new Response(null,{status:404});
  assert.ok(url.endsWith('/FBMN-Order/pulls/31'));return Response.json({number:31,state:'closed',merged:true,merge_commit_sha:merge,base:{ref:'main',repo:{id:1487165614}},head:{repo:{id:1487165614}}});
 };
 assert.deepEqual(await readAuditReceipt(env,event,request),receipt);
 merge=sha;await assert.rejects(()=>readAuditReceipt(env,event,request),/audit_receipt_merge/);
 present=false;assert.equal(await readAuditReceipt(env,event,request),null);
 main=sourceSha;await assert.rejects(()=>readAuditReceipt(env,event,request),/audit_main_advanced/);
});
