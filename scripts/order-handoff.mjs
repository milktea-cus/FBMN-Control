// Use the existing Control platform credentials only inside this protected
// owner/main workflow. Order DB schema and all existing secrets remain intact.
import {readFileSync,writeFileSync,copyFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {randomBytes,generateKeyPairSync,createPrivateKey} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {cliResult,rows,workspace,platformCliPath} from './prisma-inventory.mjs';
import {verifyProject,verifyBranch,verifyMainCi} from './prisma-service-prepare.mjs';
import {verifyLiveApiService} from './production-api-service.mjs';
import {stopOwnedVersion} from './first-schema-cleanup.mjs';
import {validatePlan} from './first-schema-core.mjs';
import {makeHandoffProof} from './order-handoff-boot.mjs';
const p=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
const repo='milktea-cus/FBMN-Control',environment='fbmn-instance-production',name='fbmn-order';
const api='https://api.github.com/repos/'+repo+'/environments/'+environment;
const receiptName='FBMN_ORDER_ACTIVATION_RECEIPT';
const need=(ok,code)=>{if(!ok)throw Error(code);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const version=id=>typeof id==='string'&&/^cpv_[a-z0-9]+$/.test(id);
const secret=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,'base64url').toString('base64url')===v;
const edge=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function vapid(v){
 try{const k=JSON.parse(v);return k.kty==='EC'&&k.crv==='P-256'&&typeof k.d==='string'&&createPrivateKey({key:k,format:'jwk'}).asymmetricKeyDetails.namedCurve==='prime256v1';}catch{return false;}
}
const credentials=Object.freeze([
 ['FBMN_ORDER_CONTROL_WRAP_KEY','FBMN_CONTROL_WRAP_KEY',secret,()=>randomBytes(32).toString('base64url')],
 ['FBMN_ORDER_WEB_PUSH_EDGE_KEY','FBMN_WEB_PUSH_EDGE_KEY',edge,()=>randomBytes(32).toString('hex')],
 ['FBMN_ORDER_WEB_PUSH_VAPID_JWK','FBMN_WEB_PUSH_VAPID_JWK',vapid,()=>JSON.stringify(generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'jwk'}))]
]);
export function readReceipt(raw){
 if(raw===null)return {sourceSha:p.sourceSha,recovery:null,business:null};
 need(raw&&Object.keys(raw).sort().join(',')==='business,recovery,sourceSha'&&raw.sourceSha===p.sourceSha&&
   (raw.recovery===null||version(raw.recovery))&&(raw.business===null||version(raw.business))&&
   (!raw.business||raw.recovery&&raw.business!==raw.recovery)&&![raw.recovery,raw.business].includes(p.oldId),'order_receipt');
 return raw;
}
export function validateHistory(history,live,r){
 const allowed=[p.oldId,r.recovery,r.business].filter(Boolean);
 need(Array.isArray(history)&&history.length<=1000&&history.every(v=>v&&version(v.id)&&
  (v.serviceId===undefined||v.serviceId===p.serviceId)&&typeof v.status==='string')&&
  new Set(history.map(x=>x.id)).size===history.length,'order_history');
 const active=history.filter(v=>v.status!=='stopped');
 need(allowed.includes(live)&&active.some(v=>v.id===live)&&active.every(v=>allowed.includes(v.id)),'order_history');
}
// A previously supplied pairing variable must not block read-only recovery.
 // Neither commissioning nor the immutable recovery entrypoint consumes it.
 // Presence alone is never a claim that its ten-minute lifetime is valid.
export function verifyHandoffPhase(mode,record,live,existing){
 if(mode==='prepare'){
  need(!record.business&&(live===p.oldId||live===record.recovery),'order_prepare_state');
 }else{
  need(mode==='activate'&&record.recovery&&(live===record.recovery||live===record.business)&&
    (existing.has('FBMN_CONTROL_ENROLLMENT_SECRET')||live===record.business),'order_pairing_required');
 }
}
export function desiredVariables(keys,relay){
 need(secret(relay)&&secret(keys.FBMN_ORDER_CONTROL_WRAP_KEY)&&relay!==keys.FBMN_ORDER_CONTROL_WRAP_KEY&&edge(keys.FBMN_ORDER_WEB_PUSH_EDGE_KEY)&&vapid(keys.FBMN_ORDER_WEB_PUSH_VAPID_JWK),'order_credentials');
 return {FBMN_PRODUCTION_ENABLED:'true',FBMN_EXPECTED_TURSO_URL:p.database,
  FBMN_EXPECTED_NEON_AUTH_URL:p.neon,FBMN_EXPECTED_AUTH_ORIGIN:p.pages,
  FBMN_EXPECTED_IMAGE_ORIGIN:p.image,FBMN_CONTROL_ORIGIN:p.control,
  FBMN_CUSTOMER_RELAY_ORIGIN:p.relay,FBMN_CUSTOMER_RELAY_TOKEN:relay,
  ...Object.fromEntries(credentials.map(([retained,runtime])=>[runtime,keys[retained]]))};
}
async function gh(path,token,method='GET',body){
 const r=await fetch(api+path,{method,redirect:'error',signal:AbortSignal.timeout(20000),
  headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',...(body?{'Content-Type':'application/json'}:{})},
  ...(body?{body:JSON.stringify(body)}:{})});
 if(method==='GET'&&r.status===404){await r.body?.cancel();return null;}
 need(r.ok,'order_github_http_'+r.status);
 if(method!=='GET'){await r.body?.cancel();return null;}return r.json();
}
async function status(base,path,headers={}){
 const r=await fetch(base+path,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json',...headers}});
 const value=r.headers.get('content-type')?.includes('application/json')?await r.json():null;
 if(value===null)await r.body?.cancel();
 return {status:r.status,value,revision:r.headers.get('x-tando-revision')};
}
async function probe(base,id,r,key){
 for(let i=0;i<25;i++){
  try{
   const ready=await status(base,'/readyz');
   if(ready.status===200&&ready.value?.status==='ready'){
    if(id===r.business){
     const live=await status(base,'/healthz'),proof=await status(base,'/api/v1/release-check',
       {Origin:p.pages,'X-Tando-Client':'web','X-Tando-Push-Edge':key});
     const denied=await status(base,'/api/v1/release-check'),paused=await status(base,'/api/v1/me');
     if(live.status===200&&live.revision===p.sourceSha&&proof.status===200&&
       proof.value?.revision===p.sourceSha&&proof.value?.webPush==='ready'&&denied.status===403&&paused.status===503&&paused.value?.error==='npp_paused')return;
    }else{
     const proof=await status(base,'/api/v1/commissioning'),v=proof.value;
     if(proof.status===200&&v?.status==='ready'&&v.instance===name&&
       v.sourceSha===(id===p.oldId?p.oldSha:p.sourceSha)&&v.schemaSha256===p.schema&&v.businessEnabled===false)return;
    }
   }
  }catch{}
  await sleep(2000);
 }
 throw Error('order_readiness');
}
function candidateOrigin(value){
 need(typeof value==='string','order_candidate_origin');
 const u=new URL(value.startsWith('https://')?value:'https://'+value);
 need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&u.pathname==='/'&&!u.search&&!u.hash&&
   /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.prisma\.(?:build|app)$/.test(u.hostname)&&u.origin!==p.origin,'order_candidate_origin');
 return u.origin;
}
async function main(env){
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8')),auth=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-policy.json'),'utf8'));
 const proof=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-order-handoff-policy.json'),'utf8'));
 const mode=event.comment?.body==='/prepare fbmn order '+env.GITHUB_SHA?'prepare':event.comment?.body==='/activate fbmn order '+env.GITHUB_SHA?'activate':null;
 need(mode&&env.GITHUB_REPOSITORY===repo&&env.GITHUB_REPOSITORY_ID==='1489891113'&&env.GITHUB_ACTOR_ID==='301684921'&&
   env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_EVENT_NAME==='issue_comment'&&env.GITHUB_RUN_ATTEMPT==='1'&&
   event.issue?.number===1&&event.issue.state==='closed'&&event.issue.pull_request?.url==='https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1'&&
   auth.operation==='order-handoff'&&auth.instance==='fbmn-control'&&auth.sourceSha===env.GITHUB_SHA&&auth.productionAuthorized===false&&
   proof.orderSha===p.sourceSha&&proof.controlSha===env.GITHUB_SHA,'order_context');
 const gt=env.FBMN_GITHUB_CONFIG_TOKEN,pt=env.FBMN_PRISMA_PROVISION_TOKEN,relay=env.FBMN_FIRST_NPP_RELAY_TOKEN;
 need(typeof gt==='string'&&gt.length>=20&&typeof pt==='string'&&pt.length>=20&&secret(relay),'order_credentials');
 const orderEnv={...env,GITHUB_REPOSITORY:p.repo,GITHUB_REPOSITORY_ID:String(p.repoId),GITHUB_SHA:p.sourceSha,GH_TOKEN:gt};
 const recheck=async()=>{await verifyMainCi(env,'fbmn-control');await verifyMainCi(orderEnv,name);};
 await recheck();
 const appPath=resolve(env.RUNNER_TEMP,'fbmn-production-api');
 const plan=validatePlan(JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-plan.json'),'utf8')));
 const profile=JSON.parse(readFileSync(join(appPath,'dist/instance.public.json'),'utf8'));
 const checked=JSON.parse(readFileSync(join(env.GITHUB_WORKSPACE,'order/backend/instance.public.json'),'utf8'));
 need(plan.instance===name&&plan.sourceSha===p.sourceSha&&plan.sha256===p.schema&&isDeepStrictEqual(profile,checked)&&profile.instanceId===name&&profile.controlOrigin===p.control,'order_artifact');
 const {ComputeClient,PreBuilt}=await import('@prisma/compute-sdk'),{createManagementApiClient}=await import('@prisma/management-api-sdk');
 const sdk=new ComputeClient(createManagementApiClient({token:pt}));
 const getApp=async id=>{const r=await sdk.showApp({appId:id});need(r.isOk(),'order_provider_read');return r.value;};
 // Verify the existing shared production roles without exposing their credentials.
 for(const [id,project,role,live,origin] of [
  ['cps_rzkrr02qigc09kqiezhjf5lz','proj_efbzvt9xba8c7om7od49smet','fbmn-control','cpv_isib2dmgolb7nda8kedbapb7',p.control],
  ['cps_n2bixfpxboeo1wg6u3kyc1v9','proj_zv80yf07otrxi65lonb8f031','fbmn-relay','cpv_ijjvk3utabke45xgfx1t22bq',p.relay]]){
  verifyLiveApiService(await getApp(id),{id,projectId:project,name:role,region:'ap-southeast-1'},{id:live,origin});
 }
 const temp=mkdtempSync(join(tmpdir(),'fbmn-order-handoff-'));
 try{
  mkdirSync(join(temp,'home'));
  const base={PATH:env.PATH,HOME:join(temp,'home'),TMPDIR:temp,CI:'true',NO_COLOR:'1'};
  const child={...base,PRISMA_SERVICE_TOKEN:pt,PRISMA_WORKSPACE_ID:workspace};
  const cli=platformCliPath(env.RUNNER_TEMP);
  const call=(args,extra={})=>spawnSync('bun',[cli,...args],{cwd:temp,env:{...child,...extra},encoding:'utf8',timeout:90000,maxBuffer:4*1024*1024});
  const read=(args,phase)=>cliResult(call(args),phase);
  const project=verifyProject(read(['project','list','--json'],'projects'),name);
  need(project.replace(/^proj_/,'')===p.projectId.replace(/^proj_/,''),'order_target');
  const readRecord=async()=>{const v=await gh('/variables/'+receiptName,gt);need(v===null||v.name===receiptName,'order_receipt');return {exists:v!==null,record:readReceipt(v===null?null:JSON.parse(v.value))};};
  let {exists,record}=await readRecord();
  async function current(){
   verifyBranch(read(['branch','list','--project',project,'--json'],'branches'),name);
   const app=await getApp(p.serviceId),live=app.latestDeploymentId;
   verifyLiveApiService(app,{id:p.serviceId,projectId:p.projectId,name,region:'ap-southeast-1'},{id:live,origin:p.origin});
   const services=rows(read(['service','list','--project',project,'--branch','main','--json'],'services'),'services');
   need(services.length===1&&services[0].id===p.serviceId&&services[0].name===name&&services[0].region==='ap-southeast-1'&&
     services[0].liveVersionId===live&&[p.origin,p.origin+'/'].includes(services[0].liveUrl),'order_target');
   const history=await sdk.listDeployments({appId:p.serviceId});
   need(history.isOk(),'order_provider_read');validateHistory(history.value,live,record);return live;
  }
  const names=()=>{
   const n=rows(read(['project','env','list','--project',project,'--role','production','--json'],'productionVariables'),'variables').map(x=>x.name??x.key);
   need(n.every(x=>/^[A-Z][A-Z0-9_]{0,99}$/.test(x??''))&&new Set(n).size===n.length,'order_variables');
   return new Set(n);
  };
  async function retain(field,id){
   const before=await readRecord();
   need(version(id)&&!record[field]&&before.exists===exists&&isDeepStrictEqual(before.record,record),'order_receipt_changed');
   const next={...record,[field]:id};
   await gh(exists?'/variables/'+receiptName:'/variables',gt,exists?'PATCH':'POST',{name:receiptName,value:JSON.stringify(next)});
   const after=await readRecord();need(after.exists&&isDeepStrictEqual(after.record,next),'order_receipt_write');record=next;exists=true;
  }
  async function listSecrets(){
   const r=await gh('/secrets?per_page=100',gt);
   need(r&&Array.isArray(r.secrets)&&r.total_count===r.secrets.length,'order_secret_inventory');
   return new Set(r.secrets.map(x=>x.name));
  }
  let live=await current(),existing=names();
  need(['DATABASE_URL','TURSO_AUTH_TOKEN','NEON_AUTH_BASE_URL','RESEND_API_KEY','FBMN_ADMIN_FCM_SERVICE_ACCOUNT'].every(k=>existing.has(k))&&
   ![...existing].some(k=>/^(TANDO_|FBMN_CUSTOMER_FCM_|FBMN_RELAY_|FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS$)/.test(k)),'order_variables');
  verifyHandoffPhase(mode,record,live,existing);
  const retained=await listSecrets(),keys={};
  // Existing keys are never overwritten. A partially completed prepare can
  // resume only with the same protected wrapping/VAPID/edge identity.
  for(const [k,runtime,valid,generate] of credentials){
   if(retained.has(k)){need(valid(env[k]),'order_credentials');keys[k]=env[k];}
   else{
    need(mode==='prepare'&&!existing.has(runtime)&&!env[k],'order_secret_adoption_required');
    keys[k]=generate();need(valid(keys[k]),'order_credentials');
   }
  }
  const wanted=desiredVariables(keys,relay);
  await probe(p.origin,live,record,keys.FBMN_ORDER_WEB_PUSH_EDGE_KEY);
  await recheck();
  if(mode==='prepare'){
   for(const [k] of credentials)if(!retained.has(k)){
    need(!(await listSecrets()).has(k),'order_secret_adoption_required');
    const r=spawnSync('gh',['secret','set',k,'--repo',repo,'--env',environment],{cwd:temp,env:{...base,GH_TOKEN:gt,GH_HOST:'github.com'},input:keys[k],encoding:'utf8',timeout:30000,maxBuffer:65536});
    need(r.status===0&&(await listSecrets()).has(k),'order_secret_write');
   }
   for(const [k,v] of Object.entries(wanted))if(!existing.has(k)){
    need(call(['project','env','add',k,'--project',project,'--role','production','--json'],{[k]:v}).status===0,'order_variable_write');
   }
  }
  existing=names();need(Object.keys(wanted).every(k=>existing.has(k)),'order_variables');
  async function advance(field,predecessor){
   let now=await current();
   if(now===record[field]){await probe(p.origin,now,record,keys.FBMN_ORDER_WEB_PUSH_EDGE_KEY);return;}
   need(now===predecessor,'order_predecessor');
   let id=record[field];
   if(!id){
    await recheck();
    copyFileSync(new URL('./order-handoff-boot.mjs',import.meta.url),join(appPath,'order-handoff-boot.mjs'));
    writeFileSync(join(appPath,'order-handoff-proof.json'),JSON.stringify(makeHandoffProof(field,p.sourceSha,wanted)),{mode:0o600});
    const result=await sdk.deploy({appId:p.serviceId,strategy:new PreBuilt({appPath,entrypoint:'order-handoff-boot.mjs'}),
      portMapping:{http:8080},skipPromote:true,timeoutSeconds:180,signal:AbortSignal.timeout(240000)});
    need(result.isOk(),'order_deploy_unknown');
    const d=result.value;id=d.deploymentId;
    need(version(id)&&d.appId===p.serviceId&&d.projectId.replace(/^proj_/,'')===p.projectId.replace(/^proj_/,'')&&
      d.appName===name&&d.region==='ap-southeast-1'&&d.promoted===false,'order_candidate_identity');
    console.log('FBMN Order '+field+' candidate '+id);await retain(field,id);
   }
   const detail=await sdk.showDeployment({deploymentId:id});
   need(detail.isOk()&&detail.value.id===id&&detail.value.serviceId===p.serviceId&&detail.value.status!=='stopped','order_candidate_identity');
   await probe(candidateOrigin(detail.value.previewDomain),id,record,keys.FBMN_ORDER_WEB_PUSH_EDGE_KEY);
   await recheck();now=await current();need(now===predecessor,'order_predecessor');
   const promoted=await sdk.promote({appId:p.serviceId,deploymentId:id,timeoutSeconds:120,signal:AbortSignal.timeout(150000)});
   need(promoted.isOk(),'order_promotion_unknown');
   need(await current()===id,'order_live_readback');
   await probe(p.origin,id,record,keys.FBMN_ORDER_WEB_PUSH_EDGE_KEY);
   await stopOwnedVersion(sdk,predecessor,p.serviceId,{expectedLive:id});
  }
  if(mode==='prepare'){
   await advance('recovery',p.oldId);live=await current();need(live===record.recovery,'order_live_readback');
   await stopOwnedVersion(sdk,p.oldId,p.serviceId,{expectedLive:live});
   console.log('FBMN Order pairing preparation ready '+JSON.stringify({sourceSha:p.sourceSha,serviceId:p.serviceId,recovery:live,readyForEnrollmentSecret:true}));
  }else{
   await advance('business',record.recovery);live=await current();need(live===record.business,'order_live_readback');
   await stopOwnedVersion(sdk,p.oldId,p.serviceId,{expectedLive:live});
   await stopOwnedVersion(sdk,record.recovery,p.serviceId,{expectedLive:live});
   console.log('FBMN Order business live '+JSON.stringify({sourceSha:p.sourceSha,serviceId:p.serviceId,business:live,origin:p.origin,ownerGranted:false,heartbeatMustBeVerified:true}));
  }
 }finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main(process.env).catch(e=>{
 const code=typeof e?.message==='string'&&/^(?:order_[a-z_]+(?:[0-9]{3})?|main_ci_not_green|main_advanced|version_stop_[a-z_]+)$/.test(e.message)?e.message:'order_handoff_failed';
 console.error('FBMN Order handoff stopped: '+code);process.exitCode=1;
});
