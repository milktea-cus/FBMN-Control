// Restore only the exact previously-live commissioning deployment. This does
// not redeploy, promote, change configuration, read credentials, or touch DB.
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {setTimeout as sleep} from 'node:timers/promises';
const source='70d8402e09cd99091087e6cb14c18b15d4be6f9f';
const previous='e48f34c9836a901dba5198618b5044acd2387355';
const old='cpv_clwfyj20fqn0koq039h5qpvs',failed='cpv_z4rswcn4gdflevlun9co2mzt';
const service='cps_mzp3zeom4lzm4lze5j4c71y3',project='proj_ljz0slruw02mndemnp92loz2';
const need=(ok,code)=>{if(!ok)throw Error(code);};
export function previousReceipt(p,r){
 return p.sourceSha===source&&p.oldId===old&&p.serviceId===service&&p.projectId===project&&
  r&&Object.keys(r).sort().join(',')==='business,recovery,sourceSha'&&
  r.sourceSha===previous&&r.recovery===failed&&r.business===null;
}
export function resumeContext(env,event,auth,proof,p){
 return env.GITHUB_REPOSITORY==='milktea-cus/FBMN-Control'&&env.GITHUB_REPOSITORY_ID==='1489891113'&&
  env.GITHUB_REPOSITORY_OWNER_ID==='301684921'&&env.GITHUB_ACTOR_ID==='301684921'&&
  env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_EVENT_NAME==='issue_comment'&&env.GITHUB_RUN_ATTEMPT==='1'&&
  /^[a-f0-9]{40}$/.test(env.GITHUB_SHA??'')&&event.comment?.body==='/prepare fbmn order '+env.GITHUB_SHA&&
  event.issue?.number===1&&event.issue.state==='closed'&&
  event.issue.pull_request?.url==='https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1'&&
  auth.operation==='order-handoff'&&auth.instance==='fbmn-control'&&auth.sourceSha===env.GITHUB_SHA&&auth.productionAuthorized===false&&
  proof.orderSha===p.sourceSha&&proof.controlSha===env.GITHUB_SHA;
}
export function validateResumeSnapshot(p,r,s){
 need(previousReceipt(p,r)&&isDeepStrictEqual(s.receipt,r),'order_resume_receipt');
 need(s.live===old&&s.id===old&&s.serviceId===service&&s.projectId===project,'order_resume_identity');
 need(typeof s.status==='string'&&Array.isArray(s.history)&&s.history.length>0&&s.history.length<=1000&&
  s.history.every(x=>x&&/^cpv_[a-z0-9]+$/.test(x.id??'')&&typeof x.status==='string'&&
    (x.serviceId===undefined||x.serviceId===service))&&new Set(s.history.map(x=>x.id)).size===s.history.length,
  'order_resume_history');
 need(s.history.some(x=>x.id===old&&x.status===s.status)&&s.history.some(x=>x.id===failed)&&
  s.history.every(x=>x.status==='stopped'||x.id===old||x.id===failed),'order_resume_history');
}
export async function resumeCommissioning(p,r,{inspect,recheck,start,pause=sleep,report=()=>{}}){
 need(previousReceipt(p,r),'order_resume_receipt');
 const read=async()=>{const s=await inspect();validateResumeSnapshot(p,r,s);return s;};
 const first=await read();
 const known=['running','stopped','starting','pending','failed','error'];
 report(known.includes(first.status)?first.status:'unknown');
 if(first.status!=='stopped')return {started:false,status:known.includes(first.status)?first.status:'unknown'};
 await recheck();
 const before=await read();
 need(before.status==='stopped','order_resume_state_changed');
 // One POST only. An error/timeout is ambiguous: do not repeat the mutation.
 await start(old);
 for(let attempt=0;attempt<10;attempt++){
  const after=await read();
  if(after.status==='running')return {started:true,status:'running'};
  need(['starting','pending','stopped'].includes(after.status),'order_resume_not_running');
  if(attempt<9)await pause(2000);
 }
 throw Error('order_resume_not_running');
}
async function main(env){
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
 // An activation or a new-source receipt never restarts a retired predecessor.
 if(event.comment?.body==='/activate fbmn order '+env.GITHUB_SHA)return;
 const p=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
 const auth=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-policy.json'),'utf8'));
 const proof=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-order-handoff-policy.json'),'utf8'));
 need(resumeContext(env,event,auth,proof,p),'order_resume_context');
 const gt=env.FBMN_GITHUB_CONFIG_TOKEN,pt=env.FBMN_PRISMA_PROVISION_TOKEN;
 need(typeof gt==='string'&&gt.length>=20&&typeof pt==='string'&&pt.length>=20,'order_resume_credentials');
 async function receipt(){
  const response=await fetch('https://api.github.com/repos/milktea-cus/FBMN-Control/environments/fbmn-instance-production/variables/FBMN_ORDER_ACTIVATION_RECEIPT',{
   method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+gt,Accept:'application/vnd.github+json'}});
  if(response.status===404){await response.body?.cancel();return null;}
  need(response.ok,'order_resume_receipt_read');
  const reader=response.body?.getReader();need(reader,'order_resume_receipt_read');
  const chunks=[];let size=0;
  try{for(;;){const item=await reader.read();if(item.done)break;size+=item.value.byteLength;need(size<=8192,'order_resume_receipt_read');chunks.push(item.value);}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  need(data.name==='FBMN_ORDER_ACTIVATION_RECEIPT','order_resume_receipt_read');
  return JSON.parse(data.value);
 }
 const r=await receipt();if(!previousReceipt(p,r))return;
 const {verifyMainCi}=await import('./prisma-service-prepare.mjs');
 const {verifyLiveApiService}=await import('./production-api-service.mjs');
 const {readOrderLogs}=await import('./order-handoff-logs.mjs');
 const recheck=async()=>{await verifyMainCi(env,'fbmn-control');await verifyMainCi({...env,GITHUB_REPOSITORY:p.repo,GITHUB_REPOSITORY_ID:String(p.repoId),GITHUB_SHA:p.sourceSha,GH_TOKEN:gt},'fbmn-order');};
 await recheck();
 const {ComputeClient}=await import('@prisma/compute-sdk');
 const {createManagementApiClient}=await import('@prisma/management-api-sdk');
 const sdk=new ComputeClient(createManagementApiClient({token:pt}));
 async function inspect(){
  const actualReceipt=await receipt();
  const a=await sdk.showApp({appId:service,signal:AbortSignal.timeout(15000)});
  need(a.isOk(),'order_resume_provider_read');
  verifyLiveApiService(a.value,{id:service,projectId:project,name:'fbmn-order',region:'ap-southeast-1'},{id:old,origin:p.origin});
  const d=await sdk.showDeployment({deploymentId:old,signal:AbortSignal.timeout(15000)});
  const h=await sdk.listDeployments({appId:service,signal:AbortSignal.timeout(15000)});
  need(d.isOk()&&h.isOk(),'order_resume_provider_read');
  return {receipt:actualReceipt,live:a.value.latestDeploymentId,projectId:project,id:d.value.id,serviceId:d.value.serviceId,status:d.value.status,history:h.value};
 }
 const result=await resumeCommissioning(p,r,{inspect,recheck,start:async id=>{
  console.log('FBMN_ORDER_COMMISSIONING_START_REQUESTED');
  const started=await sdk.startDeployment({deploymentId:id,signal:AbortSignal.timeout(45000)});
  need(started.isOk(),'order_resume_start_unknown');
 },report:status=>console.log('FBMN_ORDER_COMMISSIONING_STATE '+JSON.stringify({status}))});
 // Provider metadata is not readiness. The unchanged handoff must still prove
 // exact old HTTP receipt before transition, deployment or promotion.
 console.log('FBMN_ORDER_COMMISSIONING_RESUME '+JSON.stringify({...result,readinessVerified:false}));
 if(!result.started){
  const same=await inspect();validateResumeSnapshot(p,r,same);
  console.log('FBMN_ORDER_COMMISSIONING_LOGS '+JSON.stringify(await readOrderLogs(old,pt)));
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main(process.env).catch(e=>{
 const code=typeof e?.message==='string'&&/^(order_resume_[a-z_]+|main_ci_not_green|main_advanced)$/.test(e.message)?e.message:'order_resume_refused';
 console.error('FBMN Order commissioning resume stopped: '+code);process.exitCode=1;
});
