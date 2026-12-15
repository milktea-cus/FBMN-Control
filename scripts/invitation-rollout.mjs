// Compatible update of existing business services; Control-only releases do not redeploy Order.
// Preserve the original activation and maintenance receipts, variables,
// schema, paired connector, Owner, Resolver/Relay and scheduler.
import {readFileSync,writeFileSync,copyFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {isDeepStrictEqual as equal} from 'node:util';
import {pathToFileURL} from 'node:url';
import {randomBytes} from 'node:crypto';
import {verifyRollout,orderSha} from './invitation-rollout-preflight.mjs';
import {pinFor,verifyProject,verifyBranch} from './prisma-service-prepare.mjs';
import {cliResult,rows,workspace,platformCliPath} from './prisma-inventory.mjs';
import {validatePlan,previousOrderPricePlan} from './first-schema-core.mjs';
import {ensureCatalogUnitPriceSchema} from './catalog-unit-price-schema.mjs';
import {provider as catalogProvider} from './order-catalog-import.mjs';
import {createRequire} from 'node:module';
import {verifyLiveApiService} from './production-api-service.mjs';
import {stopOwnedVersion} from './first-schema-cleanup.mjs';
import {receiptName as directoryReceiptName,directoryReceipt,prepareDirectory,waitDirectory,probeDirectory,advanceResolver} from './resolver-directory-rollout.mjs';
import {verifyRoleReceipt,roles,probe as controlProbe,requestStatus} from './control-activate.mjs';
import {verifyActivationReceipt} from './order-upgrade-receipt.mjs';
import {probe as orderProbe,routeProbe,firstTick} from './order-upgrade.mjs';
import {desiredVariables} from './order-handoff.mjs';
import {makeHandoffProof,launcher,orderHttpPort} from './order-handoff-boot.mjs';
const p=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
const controlOld=Object.freeze({sourceSha:'7c19e07a3f63a00b6a804120257c7bee881d8ee9',recovery:'cpv_gyaweyx9q1a8kbf8aa6m8y7t',business:'cpv_isib2dmgolb7nda8kedbapb7'});
const orderOld=Object.freeze({schemaVersion:1,sourceSha:'f1be936370c62f28830c6294912ee72e1ff35707',predecessor:'cpv_cdlekxuoe0i0bpivj0f5bp44',candidate:'cpv_br6ontwv28isqkru6im8aejv'});
const controlSchema='f94d5551748476e3079d4f23815332000de680d32a759fb73430ebb034bdaa1b';
const receiptName='FBMN_INVITATION_ROLLOUT_RECEIPT';
const controlReceiptName='FBMN_CONTROL_COMPATIBLE_ROLLOUT_RECEIPT';
const orderReceiptName='FBMN_ORDER_COMPATIBLE_ROLLOUT_RECEIPT';
const initialRollout=Object.freeze({schemaVersion:1,controlSha:'dfaffd0d2497c503c41846e13d20e04abd616584',orderSha,
 controlCandidate:'cpv_dbj4g5k9j5ia6r31rzukrh48',orderCandidate:'cpv_b86jgis0zj932alnij5ahh94'});
const api='https://api.github.com/repos/milktea-cus/FBMN-Control/environments/fbmn-instance-production/variables';
const need=(v,code)=>{if(!v)throw Error(code);};
const version=v=>typeof v==='string'&&/^cpv_[a-z0-9]+$/.test(v);
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const oldIds=[controlOld.recovery,controlOld.business,orderOld.predecessor,orderOld.candidate,p.oldId,'cpv_t07avf9o7aurxg5xnyhmlq7d'];
export function receipt(raw,controlSha){
 need(sha(controlSha),'rollout_receipt');
 if(raw===null)return {schemaVersion:1,controlSha,orderSha,controlCandidate:null,orderCandidate:null};
 need(raw&&Object.keys(raw).sort().join(',')==='controlCandidate,controlSha,orderCandidate,orderSha,schemaVersion'&&
  raw.schemaVersion===1&&raw.controlSha===controlSha&&raw.orderSha===orderSha&&
  [raw.controlCandidate,raw.orderCandidate].every(v=>v===null||version(v)&&!oldIds.includes(v))&&
  (!raw.orderCandidate||raw.controlCandidate&&raw.orderCandidate!==raw.controlCandidate),'rollout_receipt');
 return raw;
}
// Reuse the last recorded candidate only if it is actually live, its
// stable source proof matches, and no unknown active version exists.
export function controlReceipt(raw,source){
 need(sha(source)&&source!==initialRollout.controlSha,'rollout_receipt');
 const allowedVersion=v=>version(v)&&!oldIds.includes(v)&&v!==initialRollout.orderCandidate;
 if(raw!==null){
  need(raw&&Object.keys(raw).sort().join(',')==='controlCandidate,previousSourceSha,previousVersion,schemaVersion,sourceSha'&&
   raw.schemaVersion===1&&sha(raw.sourceSha)&&sha(raw.previousSourceSha)&&raw.sourceSha!==raw.previousSourceSha&&
   raw.sourceSha!==initialRollout.controlSha&&allowedVersion(raw.previousVersion)&&allowedVersion(raw.controlCandidate)&&
   raw.controlCandidate!==raw.previousVersion&&raw.controlCandidate!==initialRollout.controlCandidate&&
   (raw.previousSourceSha===initialRollout.controlSha)===(raw.previousVersion===initialRollout.controlCandidate),'rollout_receipt');
  if(raw.sourceSha===source)return raw;
 }
 return {schemaVersion:1,sourceSha:source,previousSourceSha:raw?.sourceSha??initialRollout.controlSha,
  previousVersion:raw?.controlCandidate??initialRollout.controlCandidate,controlCandidate:null};
}
export function orderReceipt(raw,source){
 need(sha(source)&&source!==initialRollout.orderSha,'rollout_receipt');
 const allowedVersion=v=>version(v)&&!oldIds.includes(v)&&v!==initialRollout.controlCandidate;
 if(raw!==null){
  need(raw&&Object.keys(raw).sort().join(',')==='completed,orderCandidate,previousSourceSha,previousVersion,schemaVersion,sourceSha'&&
   raw.schemaVersion===1&&typeof raw.completed==='boolean'&&sha(raw.sourceSha)&&sha(raw.previousSourceSha)&&raw.sourceSha!==raw.previousSourceSha&&
   raw.sourceSha!==initialRollout.orderSha&&allowedVersion(raw.previousVersion)&&allowedVersion(raw.orderCandidate)&&
   raw.orderCandidate!==raw.previousVersion&&raw.orderCandidate!==initialRollout.orderCandidate&&
   (raw.previousSourceSha===initialRollout.orderSha)===(raw.previousVersion===initialRollout.orderCandidate),'rollout_receipt');
  if(raw.sourceSha===source)return raw;
  // A retained candidate is not a release receipt until the exact live
  // deployment and successful Connector cycle have both been verified.
  need(raw.completed,'rollout_order_incomplete');
 }
 return {schemaVersion:1,sourceSha:source,previousSourceSha:raw?.sourceSha??initialRollout.orderSha,
  previousVersion:raw?.orderCandidate??initialRollout.orderCandidate,orderCandidate:null,completed:false};
}
// One reviewed incident, not a generic adopt-unknown-deployment command.
// Run 49079882618 received this exact candidate from the deploy SDK and
// stopped on receipt mismatch before promotion. The live proof and all
// protected predecessor checks still have to succeed on recovery.
const receiptIncident=Object.freeze({
 runId:49079882618,controlSha:'8b9835d1098172356164be9dd843e369b4014a0d',
 sourceSha:'8e18c3a7f54e94e3719272e319b5491178cc6870',
 candidate:'cpv_w62yba79ow1r300x2ohn8hie'
});
export function knownReceiptRecovery(raw,source){
 if(source!==receiptIncident.sourceSha)return null;
 const expected=orderReceipt({...orderReceipt(null,source),orderCandidate:receiptIncident.candidate},source);
 const {completed:_,...legacy}=expected;
 if(raw===null||equal(raw,legacy))return expected;
 // A valid current receipt is handled normally. Never reinterpret a
 // different candidate, a completed receipt or unknown fields as this incident.
 return null;
}
export function verifyReceiptIncidentRun(run){
 need(run?.id===receiptIncident.runId&&run.path==='.github/workflows/invitation-rollout.yml'&&
  run.head_sha===receiptIncident.controlSha&&run.event==='issue_comment'&&run.status==='completed'&&
  run.conclusion==='failure'&&run.run_attempt===1&&run.head_branch==='main'&&
  run.actor?.id===301684921&&run.repository?.id===1489891113,'rollout_recovery_run');
}
function receiptSummary(raw,expected){
 if(raw===null)return {present:false};
 const obj=raw&&typeof raw==='object'&&!Array.isArray(raw);
 // Do not print unknown values or keys from protected variables.
 return {present:true,object:!!obj,fieldCount:obj?Object.keys(raw).length:0,
  sourceMatches:obj&&raw.sourceSha===expected.sourceSha,
  predecessorMatches:obj&&raw.previousSourceSha===expected.previousSourceSha&&raw.previousVersion===expected.previousVersion,
  candidateMatches:obj&&raw.orderCandidate===expected.orderCandidate,
  completion:obj&&typeof raw.completed==='boolean'?raw.completed:null,
  exact:equal(raw,expected)};
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export async function readReceiptAfterWrite(read,before,next,pause=sleep){
 for(let i=0;i<3;i++){
  const after=await read();
  if(equal(after,next)||!equal(after,before)||i===2)return after;
  await pause(1500);
 }
}
export async function verifyMissingResolver(base,request=requestStatus,pause=sleep,emit=()=>{}){
 const body={code:'NO-'+randomBytes(12).toString('hex').toUpperCase(),protocolVersion:1};
 for(let i=1;i<=3;i++){
  let status=0;
  try{status=(await request(base,'/api/v1/resolve',{body})).status;}catch{}
  emit({attempt:i,status});
  if(status===404)return true;
  if(![0,429,500,502,503,504].includes(status))return false;
  if(i<3)await pause(2000);
 }
 return false;
}
export function checkHistory(history,live,serviceId,previous,candidate){
 need(Array.isArray(history)&&history.length<=1000&&history.every(v=>v&&version(v.id)&&
  (v.serviceId===undefined||v.serviceId===serviceId)&&typeof v.status==='string')&&
  new Set(history.map(x=>x.id)).size===history.length,'rollout_history');
 const known=[previous,candidate].filter(Boolean),active=history.filter(v=>v.status!=='stopped');
 need(history.some(v=>v.id===previous)&&known.includes(live)&&active.some(v=>v.id===live)&&
  active.every(v=>known.includes(v.id)),'rollout_history');
}
function candidateOrigin(value,stable){
 need(typeof value==='string','rollout_candidate_origin');
 const u=new URL(value.startsWith('https://')?value:'https://'+value);
 need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&u.pathname==='/'&&!u.search&&!u.hash&&
  /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.prisma\.(?:build|app)$/.test(u.hostname)&&u.origin!==stable,'rollout_candidate_origin');
 return u.origin;
}
async function main(env){
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
 const auth=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-policy.json'),'utf8'));
 const preflight=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-order-upgrade-preflight.json'),'utf8'));
 const controlOnly=preflight.controlOnly===true,orderOnly=preflight.orderOnly===true;
 // The independent Order repository is now the sole active Order rollout path.
 need(controlOnly&&!orderOnly,'control_only_rollout');
 const targetOrderSha=preflight.orderSha??orderSha;
 const targetSource=orderOnly?targetOrderSha:env.GITHUB_SHA;
 const names=orderOnly?['fbmn-order']:controlOnly?['fbmn-control']:['fbmn-control','fbmn-order'];
 const activeReceiptName=orderOnly?orderReceiptName:controlOnly?controlReceiptName:receiptName;
 const proof=controlOnly?null:JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-order-handoff-policy.json'),'utf8'));
 const recheck=async()=>{const x=await verifyRollout(env,event,auth);need(equal(x,preflight)&&(controlOnly||(proof.orderSha===x.orderSha&&proof.controlSha===x.controlSha)),'rollout_policy');};
 await recheck();
 const gt=env.FBMN_GITHUB_CONFIG_TOKEN,pt=env.FBMN_PRISMA_PROVISION_TOKEN,key=env.FBMN_RESOLVER_LOOKUP_KEY;
 need(typeof pt==='string'&&pt.length>=20&&/^[A-Za-z0-9_-]{43}$/.test(key??''),'rollout_credential');
 const keys={FBMN_ORDER_CONTROL_WRAP_KEY:env.FBMN_ORDER_CONTROL_WRAP_KEY,FBMN_ORDER_WEB_PUSH_EDGE_KEY:env.FBMN_ORDER_WEB_PUSH_EDGE_KEY,
  FBMN_ORDER_WEB_PUSH_VAPID_JWK:env.FBMN_ORDER_WEB_PUSH_VAPID_JWK};
 const wanted=controlOnly?null:desiredVariables(keys,env.FBMN_FIRST_NPP_RELAY_TOKEN);
 async function variable(name,method='GET',value){
  const path=method==='POST'?api:api+'/'+name;
  const r=await fetch(path,{method,redirect:'error',signal:AbortSignal.timeout(20000),
   headers:{Authorization:'Bearer '+gt,Accept:'application/vnd.github+json',...(value?{'Content-Type':'application/json'}:{})},
   ...(value?{body:JSON.stringify({name,value:JSON.stringify(value)})}:{})});
  if(method==='GET'&&r.status===404){await r.body?.cancel();return null;}
  if(method!=='GET')console.log('FBMN rollout receipt write '+JSON.stringify({method,status:r.status}));
  need(r.ok,'rollout_receipt_http');
  if(method!=='GET'){await r.body?.cancel();return null;}
  const x=await r.json();need(x.name===name,'rollout_receipt');return JSON.parse(x.value);
 }
 // Never change existing protected activation/maintenance records.
 async function predecessors(){
  need(equal(await variable('FBMN_CONTROL_ACTIVATION_RECEIPT'),controlOld),'rollout_control_predecessor');
  if(controlOnly||orderOnly)
   need(equal(await variable(receiptName),initialRollout),'rollout_control_predecessor');
  if(!controlOnly){
   verifyActivationReceipt(await variable('FBMN_ORDER_ACTIVATION_RECEIPT'));
   need(equal(await variable('FBMN_ORDER_MAINTENANCE_RECEIPT'),orderOld),'rollout_order_predecessor');
  }
 }
 await predecessors();
 const parseReceipt=orderOnly?orderReceipt:controlOnly?controlReceipt:receipt;
 let raw=await variable(activeReceiptName);
 const recovery=orderOnly?knownReceiptRecovery(raw,targetSource):null;
 // The incident path may normalize only the exact missing/legacy receipt.
 // Before trusting the pinned candidate, verify the original failed owner run.
 if(recovery){
  const failed=await fetch('https://api.github.com/repos/milktea-cus/FBMN-Control/actions/runs/'+receiptIncident.runId,
   {method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+env.GH_TOKEN,Accept:'application/vnd.github+json'}});
  need(failed.ok,'rollout_recovery_run');verifyReceiptIncidentRun(await failed.json());
  console.log('FBMN Order receipt incident '+JSON.stringify(receiptSummary(raw,recovery)));
 }
 let record=recovery??parseReceipt(raw,targetSource);
 if(controlOnly||orderOnly){
  const repo=orderOnly?'milktea-cus/FBMN-Order':'milktea-cus/FBMN-Control';
  const token=orderOnly?gt:env.GH_TOKEN;
  const ancestry=await fetch('https://api.github.com/repos/'+repo+'/compare/'+record.previousSourceSha+'...'+targetSource,
   {method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'}});
  need(ancestry.ok,'rollout_ancestry');const compared=await ancestry.json();
  need(compared.status==='ahead'&&compared.merge_base_commit?.sha===record.previousSourceSha,'rollout_ancestry');
 }
 const cfg=verifyRoleReceipt(await variable('FBMN_PLATFORM_ROLES_RECEIPT'),key);
 const resolverRole=roles['fbmn-resolver'],directoryRaw=await variable(directoryReceiptName);
 const directoryRecord=directoryReceipt(directoryRaw,env.GITHUB_SHA,resolverRole.deploymentId);
 const root=join(env.RUNNER_TEMP,'invitation-control');
 const specs={
  'fbmn-control':{source:env.GITHUB_SHA,oldSource:controlOnly?record.previousSourceSha:controlOld.sourceSha,
   previous:controlOnly?record.previousVersion:controlOld.business,
   field:'controlCandidate',origin:p.control,schema:controlSchema,dir:root,entry:'control-activation-boot.mjs'},
  'fbmn-order':{source:targetOrderSha,oldSource:orderOnly?record.previousSourceSha:orderOld.sourceSha,
   previous:orderOnly?record.previousVersion:orderOld.candidate,
   field:'orderCandidate',origin:p.origin,schema:p.schema,dir:join(env.RUNNER_TEMP,'invitation-order'),entry:'index.js'}
 };
 for(const name of names){
  const t=specs[name];t.appPath=join(t.dir,'fbmn-production-api');
  const plan=validatePlan(JSON.parse(readFileSync(join(t.dir,'fbmn-first-schema-plan.json'),'utf8')));
  const priceUpgrade=orderOnly&&name==='fbmn-order'&&plan.receipts.length===14&&previousOrderPricePlan(plan).sha256===t.schema;
  need(plan.instance===name&&plan.sourceSha===t.source&&(plan.sha256===t.schema||priceUpgrade),'rollout_schema_or_artifact');
  t.pricePlan=priceUpgrade?plan:null;
 }
 if(!controlOnly){
  const profile=JSON.parse(readFileSync(join(specs['fbmn-order'].appPath,'dist/instance.public.json'),'utf8'));
  const checked=JSON.parse(readFileSync(join(env.GITHUB_WORKSPACE,'order/backend/instance.public.json'),'utf8'));
  need(equal(profile,checked)&&profile.instanceId==='fbmn-order'&&profile.controlOrigin===p.control,'rollout_order_artifact');
 }
 const {ComputeClient,PreBuilt}=await import('@prisma/compute-sdk'),{createManagementApiClient}=await import('@prisma/management-api-sdk');
 const sdk=new ComputeClient(createManagementApiClient({token:pt}));
 async function app(id){const r=await sdk.showApp({appId:id});need(r.isOk(),'rollout_provider');return r.value;}
 for(const [name,t] of Object.entries(roles)){
  const a=await app(t.serviceId),id=a.latestDeploymentId;
  if(name==='fbmn-resolver'){
   const h=await sdk.listDeployments({appId:t.serviceId});need(h.isOk(),'rollout_directory_service');
   checkHistory(h.value,id,t.serviceId,t.deploymentId,directoryRecord.resolverCandidate);
   if(directoryRecord.completed)need(id===directoryRecord.resolverCandidate,'rollout_directory_service');
  }else need(id===t.deploymentId,'rollout_role_health');
  verifyLiveApiService(a,{id:t.serviceId,projectId:t.projectId,name,region:'ap-southeast-1'},{id,origin:t.origin});
  need((await requestStatus(t.origin,'/health')).status===200,'rollout_role_health');
 }
 const temp=mkdtempSync(join(tmpdir(),'fbmn-invitation-rollout-'));
 try{
  mkdirSync(join(temp,'home'));
  const child={PATH:env.PATH,HOME:join(temp,'home'),TMPDIR:temp,CI:'true',NO_COLOR:'1',
   PRISMA_SERVICE_TOKEN:pt,PRISMA_WORKSPACE_ID:workspace};
  const cli=platformCliPath(root),call=(args,extra={})=>spawnSync('bun',[cli,...args],{cwd:temp,env:{...child,...extra},encoding:'utf8',timeout:90000,maxBuffer:4*1024*1024}),read=(args,phase)=>cliResult(call(args),phase);
  const mutate=(args,extra)=>need(call(args,extra).status===0,'rollout_directory_variable_write');
  for(const name of names){
   const t=specs[name],pin=pinFor(name);
   t.project=verifyProject(read(['project','list','--json'],'projects'),name);
   t.service={id:pin.serviceId,projectId:'proj_'+pin.id,name,region:'ap-southeast-1'};
   verifyBranch(read(['branch','list','--project',t.project,'--json'],'branches'),name);
   const variables=rows(read(['project','env','list','--project',t.project,'--role','production','--json'],'productionVariables'),'variables').map(v=>v.name??v.key);
   const needed=name==='fbmn-control'?['DATABASE_URL','TURSO_AUTH_TOKEN','FBMN_CONTROL_SUPER_ADMINS_JSON','FBMN_RESOLVER_LOOKUP_KEY','FBMN_LINK_ORIGIN']:
    ['DATABASE_URL','TURSO_AUTH_TOKEN','NEON_AUTH_BASE_URL','RESEND_API_KEY','FBMN_ADMIN_FCM_SERVICE_ACCOUNT',...Object.keys(wanted)];
   const forbidden=name==='fbmn-control'?/^(TANDO_|FBMN_RELAY_|FBMN_CUSTOMER_RELAY_|FBMN_CUSTOMER_FCM_|FBMN_ADMIN_FCM_|FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS$)/:
    /^(TANDO_|FBMN_CUSTOMER_FCM_|FBMN_RELAY_|FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS$)/;
   need(new Set(variables).size===variables.length&&needed.every(k=>variables.includes(k))&&!variables.some(k=>forbidden.test(k)),'rollout_variables');
  }
  async function checkReceipt(){
   await predecessors();
   const observed=await variable(activeReceiptName);
   if(orderOnly&&!equal(observed,raw))console.log('FBMN Order unexpected receipt '+JSON.stringify(receiptSummary(observed,record)));
   need(equal(observed,raw),'rollout_receipt_changed');
  }
  async function current(name,override=record){
   const t=specs[name],id=t.service.id;
   await checkReceipt();
   verifyBranch(read(['branch','list','--project',t.project,'--json'],'branches'),name);
   const live=(await app(id)).latestDeploymentId;
   verifyLiveApiService(await app(id),t.service,{id:live,origin:t.origin});
   const services=rows(read(['service','list','--project',t.project,'--branch','main','--json'],'services'),'services');
   need(services.length===1&&services[0].id===id&&services[0].name===name&&services[0].region==='ap-southeast-1'&&
    services[0].liveVersionId===live&&[t.origin,t.origin+'/'].includes(services[0].liveUrl),'rollout_service');
   const h=await sdk.listDeployments({appId:id});need(h.isOk(),'rollout_provider');
   checkHistory(h.value,live,id,t.previous,override[t.field]);return live;
  }
  async function probe(name,base,id,source,feature){
   if(name==='fbmn-control'){
    await controlProbe(base,source,true,key);
    if(feature){
     const denied=await requestStatus(base,'/v1/connector/customer-invite',{body:{}});
     need(denied.status===401,'rollout_control_invite');
    }
   }else{
    orderProbe(base,id,source,keys.FBMN_ORDER_WEB_PUSH_EDGE_KEY,env,'running');
    await routeProbe(base);
    if(feature){
     const r=await fetch(base+'/api/v1/admin/customer-invite',{method:'GET',redirect:'error',cache:'no-store',
      signal:AbortSignal.timeout(8000),headers:{'X-Tando-Client':'android'}});
     const ok=r.status===401;await r.body?.cancel().catch(()=>{});need(ok,'rollout_order_invite');
    }
    if(orderOnly&&source===targetOrderSha){
     for(const path of ['/api/v1/admin/settings/npp-branding','/api/v1/me/npp-branding']){
      const r=await fetch(base+path,{method:'GET',redirect:'error',cache:'no-store',
       signal:AbortSignal.timeout(8000),headers:{'X-Tando-Client':'android'}});
      const ok=r.status===401;await r.body?.cancel().catch(()=>{});need(ok,'rollout_order_branding');
     }
    }
   }
  }
  // Prove both exact predecessors (or previously retained successors) first.
  for(const name of names){
   const t=specs[name],live=await current(name);
   await probe(name,t.origin,live,live===t.previous?t.oldSource:t.source,controlOnly||orderOnly||live!==t.previous);
  }
  const prepared=await prepareDirectory({env,temp,root,read,mutate,controlProject:specs['fbmn-control'].project,resolver:resolverRole,recheck,initialCutover:!directoryRecord.completed});
  async function advance(name){
   const t=specs[name],id=t.service.id;
   let live=await current(name),candidate=record[t.field];
   if(orderOnly&&recovery&&!equal(raw,recovery)){
    // The failed run never promoted. Require the exact previous live source,
    // candidate ownership, history and new candidate readiness before repair.
    // Do not stop, create or promote anything on an ambiguous receipt.
    need(live===t.previous&&candidate===receiptIncident.candidate,'rollout_recovery_live');
    const detail=await sdk.showDeployment({deploymentId:candidate});
    need(detail.isOk()&&detail.value.id===candidate&&detail.value.serviceId===id&&detail.value.status!=='stopped','rollout_recovery_candidate');
    const history=await sdk.listDeployments({appId:id});
    need(history.isOk()&&history.value.some(v=>v.id===candidate&&v.status!=='stopped'),'rollout_recovery_candidate');
    await probe(name,candidateOrigin(detail.value.previewDomain,t.origin),candidate,t.source,true);
    await recheck();need(await current(name)===t.previous,'rollout_recovery_live');
    await checkReceipt();
    try{await variable(activeReceiptName,raw===null?'POST':'PATCH',recovery);}catch{}
    const observed=await readReceiptAfterWrite(()=>variable(activeReceiptName),raw,recovery);
    console.log('FBMN Order receipt recovery readback '+JSON.stringify(receiptSummary(observed,recovery)));
    need(equal(observed,recovery),'rollout_receipt_write');
    raw=observed;record=recovery;
   }
   if(live===t.previous){
    if(!candidate){
     await recheck();need(await current(name)===t.previous,'rollout_predecessor');
     if(name==='fbmn-control'){
      writeFileSync(join(t.appPath,'control-activation.json'),JSON.stringify({mode:'business',sourceSha:t.source,...cfg,directoryProof:prepared.writerProof}),{mode:0o600});
     }else{
      const boot=new URL('./order-handoff-boot.mjs',import.meta.url);
      const proof=JSON.stringify(makeHandoffProof('business',t.source,wanted));
      copyFileSync(boot,join(t.appPath,'order-handoff-boot.mjs'));
      writeFileSync(join(t.appPath,'order-handoff-proof.json'),proof,{mode:0o600});
      writeFileSync(join(t.appPath,'index.js'),launcher);
      // Never execute a newly selected Order archive (including its Bun
      // project configuration) on the credential-bearing deployment runner.
      // CI tests the exact archive; here test only the trusted launcher and
      // refusal guard with data in a fresh directory, no candidate modules.
      const smokeDir=join(temp,'order-boot-smoke');
      mkdirSync(smokeDir,{mode:0o700});
      copyFileSync(boot,join(smokeDir,'order-handoff-boot.mjs'));
      writeFileSync(join(smokeDir,'index.js'),launcher);
      writeFileSync(join(smokeDir,'order-handoff-proof.json'),proof,{mode:0o600});
      writeFileSync(join(smokeDir,'plan.json'),JSON.stringify({instance:'fbmn-order',sourceSha:t.source}));
      const smoke=spawnSync('bun',[join(smokeDir,'index.js')],{cwd:smokeDir,
       env:{PATH:env.PATH,HOME:join(temp,'home')},encoding:'utf8',timeout:15000,maxBuffer:65536});
      need(smoke.status===1&&smoke.stdout.includes('FBMN_ORDER_BOOT_STARTED')&&
       smoke.stderr.includes('FBMN_ORDER_CONFIGURATION_REFUSED')&&!smoke.stdout.includes('FBMN_ORDER_CONFIGURATION_VERIFIED'),'rollout_order_smoke');
     }
     const deployed=await sdk.deploy({appId:id,strategy:new PreBuilt({appPath:t.appPath,entrypoint:t.entry}),
      portMapping:{http:name==='fbmn-order'?orderHttpPort:8080},skipPromote:true,timeoutSeconds:180,signal:AbortSignal.timeout(240000)});
     need(deployed.isOk(),'rollout_deploy_unknown');const d=deployed.value;candidate=d.deploymentId;
     need(version(candidate)&&d.appId===id&&d.projectId.replace(/^proj_/,'')===t.service.projectId.replace(/^proj_/,'')&&
      d.appName===name&&d.region==='ap-southeast-1'&&d.promoted===false,'rollout_candidate');
     const next=parseReceipt({...record,[t.field]:candidate},targetSource);
     console.log('FBMN invitation '+name+' exact candidate '+candidate);
     await checkReceipt();
     try{await variable(activeReceiptName,raw===null?'POST':'PATCH',next);}catch{}
     const observed=await readReceiptAfterWrite(()=>variable(activeReceiptName),raw,next);
     if(orderOnly)console.log('FBMN Order candidate receipt readback '+JSON.stringify(receiptSummary(observed,next)));
     if(!equal(observed,next)){
      // If absence is confirmed, stop only the exact SDK-returned candidate.
      // Otherwise never adopt or stop an ambiguous version.
      need(equal(observed,raw),'rollout_receipt_changed');
      await recheck();
      need(await current(name,next)===t.previous,'rollout_predecessor');
      await stopOwnedVersion(sdk,candidate,id,{expectedLive:t.previous});
      throw Error('rollout_receipt_write');
     }
     raw=observed;record=next;
    }
    const detail=await sdk.showDeployment({deploymentId:candidate});
    need(detail.isOk()&&detail.value.id===candidate&&detail.value.serviceId===id&&detail.value.status!=='stopped','rollout_candidate');
    await probe(name,candidateOrigin(detail.value.previewDomain,t.origin),candidate,t.source,true);
    await recheck();need(await current(name)===t.previous,'rollout_predecessor');
    const promoted=await sdk.promote({appId:id,deploymentId:candidate,timeoutSeconds:120,signal:AbortSignal.timeout(150000)});
    need(promoted.isOk(),'rollout_promotion_unknown');
   }
   live=await current(name);need(live===record[t.field],'rollout_live');
   await probe(name,t.origin,live,t.source,true);
   if(name==='fbmn-control'){
    const p=await requestStatus(t.origin,'/api/v1/commissioning');
    need(p.status===200&&p.value?.resolverDirectory===true,'rollout_directory_writer_mode');
   }
   await recheck();need(await current(name)===live,'rollout_live');
   await stopOwnedVersion(sdk,t.previous,id,{expectedLive:live});
   need(await current(name)===live,'rollout_live');
   console.log('FBMN invitation '+name+' live '+JSON.stringify({sourceSha:t.source,version:live,serviceId:id}));
  }
  if(!orderOnly)await advance('fbmn-control');
  // The exact predecessor writer has stopped. Prove the committed Registry
  // and directory before directing independent Resolver traffic to it.
  const proof=directoryRecord.completed?null:await waitDirectory(async()=>{
   const p=await prepared.proof();await probeDirectory(specs['fbmn-control'].origin,p,{key});return p;
  });
  const resolverVersion=await advanceResolver({sdk,PreBuilt,resolver:resolverRole,prepared,raw:directoryRaw,record:directoryRecord,variable,recheck,checkHistory,readReceiptAfterWrite,legacyProof:cfg,source:env.GITHUB_SHA});
  if(proof){
   // advanceResolver already verified the final census and live probes before
   // marking the cutover completed. Do not repeat a gating proof afterward.
   console.log('FBMN independent directory live '+JSON.stringify({sourceSha:env.GITHUB_SHA,resolverVersion,instances:proof.instances,active:proof.codes.length,denied:proof.denied.length}));
  }else{
   // Routine Control deploys must work even if every NPP is paused.
   await probeDirectory(resolverRole.origin,{codes:[],denied:[]},{independent:true});
   console.log('FBMN independent Resolver retained '+resolverVersion);
  }
  need(await verifyMissingResolver(roles['fbmn-resolver'].origin,requestStatus,sleep,
   result=>console.log('FBMN Resolver negative probe '+JSON.stringify(result))),'rollout_resolver');
  if(!controlOnly){
   const t=specs['fbmn-order'];
   // The tested 14-receipt runtime reads either exact schema. Promote it
   // while the old schema is still intact; an interrupted migration then
   // leaves a restartable live version. Never restore a stale full DB copy.
   const token=env.FBMN_TURSO_PLATFORM_TOKEN;
   if(t.pricePlan)need(typeof token==='string'&&token.length>=16&&token===token.trim(),'rollout_schema_credential');
   await advance('fbmn-order');
   if(t.pricePlan){
    const liveCandidate=async()=>{
     await recheck();
     const live=await current('fbmn-order');
     need(live===record.orderCandidate&&live!==t.previous,'rollout_price_live');
     await probe('fbmn-order',t.origin,live,t.source,true);
    };
    await liveCandidate();
    const connect=createRequire(join(root,'fbmn-production-api','package.json'))('@libsql/client').createClient;
    await ensureCatalogUnitPriceSchema(t.pricePlan,{provider:await catalogProvider(token),connect,runId:env.GITHUB_RUN_ID,recheck:liveCandidate});
    await liveCandidate();
   }
   const synced=await firstTick();
   need(synced,'rollout_first_cycle');
   if(orderOnly){
    // Recheck exact source, deployment identity and receipt after the cycle.
    // Persist completion separately from candidate retention, with readback.
    await recheck();
    need(await current('fbmn-order')===record.orderCandidate,'rollout_live');
    if(!record.completed){
     const completed=parseReceipt({...record,completed:true},targetSource);
     await checkReceipt();
     try{await variable(activeReceiptName,'PATCH',completed);}catch{}
     const observed=await readReceiptAfterWrite(()=>variable(activeReceiptName),raw,completed);
     console.log('FBMN Order completed receipt readback '+JSON.stringify(receiptSummary(observed,completed)));
     need(equal(observed,completed),'rollout_receipt_write');
     raw=observed;record=completed;
    }
   }
  }
  console.log((orderOnly?'FBMN compatible Order rollout complete ':controlOnly?'FBMN compatible Control rollout complete ':'FBMN invitation backend rollout complete ')+JSON.stringify(record));
 }finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main(process.env).catch(e=>{
 const code=e?.message;
 console.error('FBMN invitation rollout stopped: '+(/^(?:rollout_[a-z_]+|main_advanced|main_ci_not_green|version_stop_[a-z_]+|upgrade_[a-z_]+|activation_[a-z_]+)$/.test(code??'')?code:'provider_or_contract_failed'));
 process.exitCode=1;
});
