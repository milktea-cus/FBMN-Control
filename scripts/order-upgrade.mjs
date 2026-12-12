// Existing first-NPP business upgrade only. Keep original activation receipt,
// database schema, enrollment, all variables and protected keys unchanged.
import {readFileSync,writeFileSync,copyFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {cliResult,rows,workspace,platformCliPath} from './prisma-inventory.mjs';
import {verifyProject,verifyBranch} from './prisma-service-prepare.mjs';
import {verifyLiveApiService} from './production-api-service.mjs';
import {stopOwnedVersion} from './first-schema-cleanup.mjs';
import {validatePlan} from './first-schema-core.mjs';
import {makeHandoffProof,launcher,orderHttpPort} from './order-handoff-boot.mjs';
import {parseOrderProbeOutput,orderProbeTimeoutMs} from './order-handoff-probe.mjs';
import {readOrderLogs} from './order-handoff-logs.mjs';
import {desiredVariables} from './order-handoff.mjs';
import {verifyUpgrade} from './order-upgrade-preflight.mjs';
const p=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
const activation=Object.freeze({sourceSha:p.sourceSha,recovery:'cpv_t07avf9o7aurxg5xnyhmlq7d',business:'cpv_cdlekxuoe0i0bpivj0f5bp44'});
const receiptName='FBMN_ORDER_MAINTENANCE_RECEIPT';
const api='https://api.github.com/repos/milktea-cus/FBMN-Control/environments/fbmn-instance-production';
const name='fbmn-order',need=(v,code)=>{if(!v)throw Error(code);};
const version=v=>typeof v==='string'&&/^cpv_[a-z0-9]+$/.test(v);
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export function verifyActivationReceipt(raw){
 need(isDeepStrictEqual(raw,activation),'upgrade_activation_receipt');
}
export function upgradeReceipt(raw,sourceSha){
 need(sha(sourceSha)&&sourceSha!==activation.sourceSha,'upgrade_source');
 if(raw===null)return {schemaVersion:1,sourceSha,predecessor:activation.business,candidate:null};
 need(raw&&Object.keys(raw).sort().join(',')==='candidate,predecessor,schemaVersion,sourceSha'&&
  raw.schemaVersion===1&&raw.sourceSha===sourceSha&&raw.predecessor===activation.business&&
  version(raw.candidate)&&![p.oldId,activation.recovery,activation.business].includes(raw.candidate),'upgrade_receipt');
 return raw;
}
export function verifyUpgradeHistory(history,live,record){
 need(Array.isArray(history)&&history.length<=1000&&history.every(v=>v&&version(v.id)&&
  (v.serviceId===undefined||v.serviceId===p.serviceId)&&typeof v.status==='string')&&
  new Set(history.map(x=>x.id)).size===history.length,'upgrade_history');
 const known=[record.predecessor,record.candidate].filter(Boolean),active=history.filter(v=>v.status!=='stopped');
 need(known.includes(live)&&active.some(v=>v.id===live)&&active.every(v=>known.includes(v.id))&&
  [p.oldId,activation.recovery].every(id=>history.some(v=>v.id===id&&v.status==='stopped')),'upgrade_history');
}
async function gh(path,token,method='GET',body){
 const r=await fetch(api+path,{method,redirect:'error',signal:AbortSignal.timeout(20000),
  headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',...(body?{'Content-Type':'application/json'}:{})},
  ...(body?{body:JSON.stringify(body)}:{})});
 if(method==='GET'&&r.status===404){await r.body?.cancel();return null;}
 need(r.ok,'upgrade_github');
 if(method!=='GET'){await r.body?.cancel();return null;}return r.json();
}
function candidateOrigin(value){
 need(typeof value==='string','upgrade_candidate_origin');
 const u=new URL(value.startsWith('https://')?value:'https://'+value);
 need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&u.pathname==='/'&&!u.search&&!u.hash&&
  /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.prisma\.(?:build|app)$/.test(u.hostname)&&u.origin!==p.origin,'upgrade_candidate_origin');
 return u.origin;
}
function probe(base,id,sourceSha,key,env){
 const checked=spawnSync('node',[new URL('./order-handoff-probe.mjs',import.meta.url).pathname],{
  env:{PATH:env.PATH,HOME:env.RUNNER_TEMP,CI:'true'},input:JSON.stringify({base,mode:'business',key,expectedRevision:sourceSha}),
  encoding:'utf8',timeout:orderProbeTimeoutMs('business'),maxBuffer:16384});
 const result=parseOrderProbeOutput(checked.stdout);
 console.log('FBMN Order upgrade proof '+JSON.stringify({version:id,location:base===p.origin?'live':'candidate',
  ...(result??{attempts:0,readiness502s:0,status:0,kind:'child',stage:'input'})}));
 need(checked.status===0&&result?.kind==='ready','upgrade_readiness');
}
async function routeProbe(base,request=fetch){
 const r=await request(base+'/maintenance/tick',{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)});
 const ok=r.status===405&&r.headers.get('allow')?.toUpperCase()==='POST';
 await r.body?.cancel().catch(()=>{});need(ok,'upgrade_route');
}
export async function firstTick(request=fetch,pause=sleep){
 // POST has no caller-controlled command/body. It runs the pre-existing
 // authenticated Connector. Retry only its input-free trigger, not a DB write.
 for(let attempt=1;attempt<=3;attempt++){
  let status=0,ok=false;
  try{
   const r=await request(p.origin+'/maintenance/tick',{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(47000)});
   status=r.status;
   const reader=r.body?.getReader();
   if(reader){let size=0;const chunks=[];
    try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>1024)break;chunks.push(part.value);}
     if(size<=1024&&r.status===200)ok=isDeepStrictEqual(JSON.parse(Buffer.concat(chunks).toString('utf8')),{status:'synced'});
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
   }
  }catch{}
  console.log('FBMN Order upgrade maintenance '+JSON.stringify({attempt,status,ok}));
  if(ok)return true;
  if(attempt<3)await pause(46000);
 }
 return false;
}
async function main(env){
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
 const auth=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-policy.json'),'utf8'));
 const prior=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-order-upgrade-preflight.json'),'utf8'));
 const proof=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-order-handoff-policy.json'),'utf8'));
 const recheck=async()=>{const x=await verifyUpgrade(env,event,auth);need(isDeepStrictEqual(x,prior)&&proof.orderSha===x.orderSha&&proof.controlSha===x.controlSha,'upgrade_policy');return x;};
 const {orderSha}=await recheck(),gt=env.FBMN_GITHUB_CONFIG_TOKEN,pt=env.FBMN_PRISMA_PROVISION_TOKEN;
 need(typeof pt==='string'&&pt.length>=20,'upgrade_credential');
 const keys={FBMN_ORDER_CONTROL_WRAP_KEY:env.FBMN_ORDER_CONTROL_WRAP_KEY,FBMN_ORDER_WEB_PUSH_EDGE_KEY:env.FBMN_ORDER_WEB_PUSH_EDGE_KEY,
  FBMN_ORDER_WEB_PUSH_VAPID_JWK:env.FBMN_ORDER_WEB_PUSH_VAPID_JWK};
 const wanted=desiredVariables(keys,env.FBMN_FIRST_NPP_RELAY_TOKEN);
 const appPath=resolve(env.RUNNER_TEMP,'fbmn-production-api'),plan=validatePlan(JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-plan.json'),'utf8')));
 const profile=JSON.parse(readFileSync(join(appPath,'dist/instance.public.json'),'utf8')),checked=JSON.parse(readFileSync(join(env.GITHUB_WORKSPACE,'order/backend/instance.public.json'),'utf8'));
 need(plan.instance===name&&plan.sourceSha===orderSha&&plan.sha256===p.schema&&isDeepStrictEqual(profile,checked)&&
  profile.instanceId===name&&profile.controlOrigin===p.control,'upgrade_artifact');
 const {ComputeClient,PreBuilt}=await import('@prisma/compute-sdk'),{createManagementApiClient}=await import('@prisma/management-api-sdk');
 const sdk=new ComputeClient(createManagementApiClient({token:pt}));
 async function app(id){const r=await sdk.showApp({appId:id});need(r.isOk(),'upgrade_provider');return r.value;}
 for(const [id,project,role,live,origin] of [
  ['cps_rzkrr02qigc09kqiezhjf5lz','proj_efbzvt9xba8c7om7od49smet','fbmn-control','cpv_isib2dmgolb7nda8kedbapb7',p.control],
  ['cps_n2bixfpxboeo1wg6u3kyc1v9','proj_zv80yf07otrxi65lonb8f031','fbmn-relay','cpv_ijjvk3utabke45xgfx1t22bq',p.relay]]){
  verifyLiveApiService(await app(id),{id,projectId:project,name:role,region:'ap-southeast-1'},{id:live,origin});
 }
 const temp=mkdtempSync(join(tmpdir(),'fbmn-order-upgrade-'));
 try{
  mkdirSync(join(temp,'home'));
  const base={PATH:env.PATH,HOME:join(temp,'home'),TMPDIR:temp,CI:'true',NO_COLOR:'1'};
  const child={...base,PRISMA_SERVICE_TOKEN:pt,PRISMA_WORKSPACE_ID:workspace};
  const cli=platformCliPath(env.RUNNER_TEMP);
  const read=(args,phase)=>cliResult(spawnSync('bun',[cli,...args],{cwd:temp,env:child,encoding:'utf8',timeout:90000,maxBuffer:4*1024*1024}),phase);
  const project=verifyProject(read(['project','list','--json'],'projects'),name);
  need(project.replace(/^proj_/,'')===p.projectId.replace(/^proj_/,''),'upgrade_project');
  async function checkActivation(){
   const v=await gh('/variables/FBMN_ORDER_ACTIVATION_RECEIPT',gt);
   need(v?.name==='FBMN_ORDER_ACTIVATION_RECEIPT','upgrade_activation_receipt');
   verifyActivationReceipt(JSON.parse(v.value));
  }
  async function getRecord(){
   await checkActivation();const v=await gh('/variables/'+receiptName,gt);
   need(v===null||v.name===receiptName,'upgrade_receipt');
   return {exists:v!==null,record:upgradeReceipt(v===null?null:JSON.parse(v.value),orderSha)};
  }
  let {exists,record}=await getRecord();
  async function current(){
   const r=await getRecord();need(r.exists===exists&&isDeepStrictEqual(r.record,record),'upgrade_receipt_changed');
   verifyBranch(read(['branch','list','--project',project,'--json'],'branches'),name);
   const a=await app(p.serviceId),live=a.latestDeploymentId;
   verifyLiveApiService(a,{id:p.serviceId,projectId:p.projectId,name,region:'ap-southeast-1'},{id:live,origin:p.origin});
   const services=rows(read(['service','list','--project',project,'--branch','main','--json'],'services'),'services');
   need(services.length===1&&services[0].id===p.serviceId&&services[0].name===name&&services[0].region==='ap-southeast-1'&&
    services[0].liveVersionId===live&&[p.origin,p.origin+'/'].includes(services[0].liveUrl),'upgrade_service');
   const history=await sdk.listDeployments({appId:p.serviceId});need(history.isOk(),'upgrade_provider');
   verifyUpgradeHistory(history.value,live,record);return live;
  }
  const names=rows(read(['project','env','list','--project',project,'--role','production','--json'],'productionVariables'),'variables').map(x=>x.name??x.key);
  need(new Set(names).size===names.length&&names.every(k=>/^[A-Z][A-Z0-9_]{0,99}$/.test(k??''))&&
    ['DATABASE_URL','TURSO_AUTH_TOKEN','NEON_AUTH_BASE_URL','RESEND_API_KEY','FBMN_ADMIN_FCM_SERVICE_ACCOUNT',...Object.keys(wanted)].every(k=>names.includes(k))&&
    !names.some(k=>/^(TANDO_|FBMN_CUSTOMER_FCM_|FBMN_RELAY_|FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS$)/.test(k)),'upgrade_variables');
  const key=keys.FBMN_ORDER_WEB_PUSH_EDGE_KEY;
  let live=await current();
  if(live===record.predecessor){
   probe(p.origin,live,activation.sourceSha,key,env);
   if(!record.candidate){
    await recheck();need(await current()===record.predecessor,'upgrade_predecessor');
    copyFileSync(new URL('./order-handoff-boot.mjs',import.meta.url),join(appPath,'order-handoff-boot.mjs'));
    writeFileSync(join(appPath,'order-handoff-proof.json'),JSON.stringify(makeHandoffProof('business',orderSha,wanted)),{mode:0o600});
    writeFileSync(join(appPath,'index.js'),launcher);
    const smoke=spawnSync('bun',[join(appPath,'index.js')],{cwd:appPath,
     env:{PATH:env.PATH,HOME:join(temp,'home')},encoding:'utf8',timeout:15000,maxBuffer:65536});
    need(smoke.status===1&&smoke.stdout.split(/\r?\n/).includes('FBMN_ORDER_BOOT_STARTED')&&
     smoke.stderr.split(/\r?\n/).includes('FBMN_ORDER_CONFIGURATION_REFUSED')&&!smoke.stdout.includes('FBMN_ORDER_CONFIGURATION_VERIFIED'),'upgrade_smoke');
    const deployed=await sdk.deploy({appId:p.serviceId,strategy:new PreBuilt({appPath,entrypoint:'index.js'}),
     portMapping:{http:orderHttpPort},skipPromote:true,timeoutSeconds:180,signal:AbortSignal.timeout(240000)});
    need(deployed.isOk(),'upgrade_deploy_unknown');const d=deployed.value,id=d.deploymentId;
    need(version(id)&&d.appId===p.serviceId&&d.projectId.replace(/^proj_/,'')===p.projectId.replace(/^proj_/,'')&&
     d.appName===name&&d.region==='ap-southeast-1'&&d.promoted===false,'upgrade_candidate');
    const before=await getRecord();need(before.exists===exists&&isDeepStrictEqual(before.record,record),'upgrade_receipt_changed');
    const next=upgradeReceipt({...record,candidate:id},orderSha);
    await gh(exists?'/variables/'+receiptName:'/variables',gt,exists?'PATCH':'POST',{name:receiptName,value:JSON.stringify(next)});
    const after=await getRecord();need(after.exists&&isDeepStrictEqual(after.record,next),'upgrade_receipt_write');
    exists=true;record=next;console.log('FBMN Order retained maintenance candidate '+id);
   }
   const detail=await sdk.showDeployment({deploymentId:record.candidate});
   need(detail.isOk()&&detail.value.id===record.candidate&&detail.value.serviceId===p.serviceId&&detail.value.status!=='stopped','upgrade_candidate');
   try{const origin=candidateOrigin(detail.value.previewDomain);probe(origin,record.candidate,orderSha,key,env);await routeProbe(origin);}
   catch(e){const same=await sdk.showDeployment({deploymentId:record.candidate});
    if(same.isOk()&&same.value.id===record.candidate&&same.value.serviceId===p.serviceId)
     console.log('FBMN Order maintenance candidate log evidence '+JSON.stringify({version:record.candidate,...await readOrderLogs(record.candidate,pt)}));
    throw e;
   }
   await recheck();need(await current()===record.predecessor,'upgrade_predecessor');
   const promoted=await sdk.promote({appId:p.serviceId,deploymentId:record.candidate,timeoutSeconds:120,signal:AbortSignal.timeout(150000)});
   need(promoted.isOk(),'upgrade_promotion_unknown');
  }
  live=await current();need(live===record.candidate,'upgrade_live');
  probe(p.origin,live,orderSha,key,env);await routeProbe(p.origin);
  await recheck();need(await current()===live,'upgrade_live');
  await stopOwnedVersion(sdk,record.predecessor,p.serviceId,{expectedLive:live});
  need(await current()===live,'upgrade_live');
  const synced=await firstTick();
  console.log('FBMN Order maintenance upgrade live '+JSON.stringify({sourceSha:orderSha,serviceId:p.serviceId,version:live,firstCycleSynced:synced,sustainedHeartbeatMustBeVerified:true}));
  need(synced,'upgrade_first_cycle');
 }finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 main(process.env).catch(error=>{const code=error?.message;
  console.error('FBMN Order maintenance upgrade stopped: '+(/^upgrade_[a-z_]+$/.test(code??'')?code:'provider_or_contract_failed'));process.exitCode=1;});
}
