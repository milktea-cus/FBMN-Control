// In-place Control business activation, preserving a tested compatible
// read-only recovery version. No schema changes, registry seed, or role grants.
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {context,workspace,cliResult,rows,platformCliPath} from './prisma-inventory.mjs';
import {prepare,pinFor,verifyMainCi} from './prisma-service-prepare.mjs';
import {validatePlan} from './first-schema-core.mjs';
import {verifyLiveApiService,previousControl} from './production-api-service.mjs';
import {stopOwnedVersion} from './first-schema-cleanup.mjs';
import {configurationDigest} from './platform-runtime-proof.mjs';
import {parseReceipts} from './platform-provision-state.mjs';
import {relayOrigin,parseProbeOutput} from './control-relay-readiness.mjs';
const repo='milktea-cus/FBMN-Control',envName='fbmn-instance-production',name='fbmn-control',pin=pinFor(name);
const api='https://api.github.com/repos/'+repo+'/environments/'+envName;
const schema='f94d5551748476e3079d4f23815332000de680d32a759fb73430ebb034bdaa1b';
const old=Object.freeze({id:'cpv_d9o0o11tlks8v4a7af5eb1re',sourceSha:'a7ee23c785086a16470db8cebfd7a4a8525dc6c4',origin:'https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build'});
const roleSource='95c296c5b0eeea2b0568cef74272f27a05b672c5';
export const roles=Object.freeze({
 'fbmn-resolver':{projectId:'proj_ey2follam398fl58010khks6',branchId:'br_hqnxp0xz2u88cca3z6zm7gni',serviceId:'cps_cfa7z25cak13yhu4ooruzsdw',deploymentId:'cpv_d4sc275k8vofwfsy8c9xhvjf',origin:'https://cfa7z25cak13yhu4ooruzsdw.sin.prisma.build'},
 'fbmn-relay':{projectId:'proj_zv80yf07otrxi65lonb8f031',branchId:'br_gm5bl99tx73iax0kg83x5zfn',serviceId:'cps_n2bixfpxboeo1wg6u3kyc1v9',deploymentId:'cpv_ijjvk3utabke45xgfx1t22bq',origin:relayOrigin}
});
const receiptName='FBMN_CONTROL_ACTIVATION_RECEIPT';
const need=(ok,code)=>{if(!ok)throw Error(code);};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const canonical=id=>typeof id==='string'?id.replace(/^proj_/,''):null;
const version=id=>typeof id==='string'&&/^cpv_[a-z0-9]+$/.test(id);
const origin=v=>{need(typeof v==='string','activation_origin');const u=new URL(v.startsWith('https://')?v:'https://'+v);need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&u.pathname==='/'&&!u.search&&!u.hash&&/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.prisma\.(?:build|app)$/.test(u.hostname),'activation_origin');return u.origin;};
export function readReceipt(value,source){
 if(value===null)return {sourceSha:source,recovery:null,business:null};
 need(value&&Object.keys(value).sort().join(',')==='business,recovery,sourceSha'&&value.sourceSha===source&&
 (value.recovery===null||version(value.recovery))&&(value.business===null||version(value.business))&&
 (!value.business||value.recovery&&value.business!==value.recovery)&&![value.recovery,value.business].includes(old.id),'activation_receipt');
 return value;
}
export function verifyRoleReceipt(raw,key){
 const records=parseReceipts(raw);
 need(Object.keys(records).length===2,'activation_role_receipt');
 for(const [n,p] of Object.entries(roles)){
  const x=records[n];
  need(x?.sourceSha===roleSource&&Object.entries(p).filter(([k])=>k!=='origin').every(([k,v])=>x[k]===v),'activation_role_receipt');
 }
 const x=records['fbmn-resolver'];
 need(configurationDigest(x.name,{FBMN_RESOLVER_LOOKUP_KEY:key},x.configuration.salt)===x.configuration.digest,'activation_role_key');
 return x.configuration;
}
export function validateHistory(history,live,record,allowRetired=false){
 const allowed=[old.id,record.recovery,record.business].filter(Boolean);
 // The previous auth-only version was promoted away from by the successful
 // run 48762559105. That driver did not stop the replaced version. It is the
 // only extra non-live version eligible for a stop-only reconciliation.
 const canReconcile=allowRetired&&live===old.id&&!record.recovery&&!record.business;
 const shape=Array.isArray(history)&&history.length<=1000&&history.every(v=>v&&version(v.id)&&(v.serviceId===undefined||v.serviceId===pin.serviceId)&&typeof v.status==='string')&&new Set(history.map(x=>x.id)).size===history.length;
 need(shape,'activation_version_conflict');
 const active=history.filter(v=>v.status!=='stopped');
 const retired=active.filter(v=>v.id===previousControl.id);
 const unknown=active.filter(v=>!allowed.includes(v.id)&&!(canReconcile&&v.id===previousControl.id));
 if(!allowed.includes(live)||!active.some(v=>v.id===live)||unknown.length){
  // Only verified public deployment identifiers and fixed classifications.
  console.info('FBMN activation history conflict '+JSON.stringify({live:version(live)?live:'invalid',active:active.map(v=>({id:v.id,kind:allowed.includes(v.id)?'expected':v.id===previousControl.id?'retired-auth':'unknown'}))}));
  throw Error('activation_version_conflict');
 }
 return canReconcile?retired.map(v=>v.id):[];
}
async function gh(path,token,method='GET',body){
 const response=await fetch(api+path,{method,redirect:'error',signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(method==='GET'&&response.status===404){await response.body?.cancel();return null;}
 need(response.ok,'activation_github_http_'+response.status);
 if(method!=='GET'){await response.body?.cancel();return null;}
 return response.json();
}
export async function requestStatus(base,path,{body,key}={}){
 const r=await fetch(base+path,{method:body===undefined?'GET':'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'}),...(key?{Authorization:'Bearer '+key}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const status=r.status;let value=null;
 if(r.ok&&r.headers.get('content-type')?.includes('application/json'))value=await r.json();
 else await r.body?.cancel();
 return {status,value};
}
export async function probe(base,source,business,key){
 const code='NO-'+randomBytes(12).toString('hex').toUpperCase(),body={code,protocolVersion:1};
 for(let i=0;i<25;i++){
  try{
   const proof=await requestStatus(base,'/api/v1/commissioning'),p=proof.value;
   if(proof.status===200&&p?.status==='ready'&&p.instance===name&&p.sourceSha===source&&p.schemaSha256===schema&&p.authEnabled===true&&p.businessEnabled===business){
    const ready=await requestStatus(base,'/readyz'),list=await requestStatus(base,'/admin/v1/list',{body:{query:'',offset:0}}),
    create=await requestStatus(base,'/admin/v1/create',{body:{}}),enroll=await requestStatus(base,'/v1/connector/enroll',{body:{}}),
    lookup=await requestStatus(base,'/internal/v1/resolve',{body,key}),denied=await requestStatus(base,'/internal/v1/resolve',{body});
    if(ready.status===200&&list.status===401&&create.status===(business?401:503)&&enroll.status===(business?401:503)&&
      lookup.status===(business?404:503)&&denied.status===(business?401:503))return;
   }
  }catch{}
  await pause(2000);
 }
 throw Error('activation_readiness');
}
async function main(env){
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
 need(context(env,event,'activate-business')===name,'untrusted_context');
 const auth=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-policy.json'),'utf8')),plan=validatePlan(JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-plan.json'),'utf8')));
 need(auth.operation==='activate-business'&&auth.instance===name&&auth.serviceId===pin.serviceId&&auth.sourceSha===env.GITHUB_SHA&&auth.productionAuthorized===false&&plan.instance===name&&plan.sourceSha===env.GITHUB_SHA&&plan.sha256===schema,'activation_policy');
 const gt=env.FBMN_GITHUB_CONFIG_TOKEN,pt=env.FBMN_PRISMA_PROVISION_TOKEN,key=env.FBMN_RESOLVER_LOOKUP_KEY;
 need(typeof gt==='string'&&gt.length>=20&&typeof pt==='string'&&pt.length>=20&&/^[A-Za-z0-9_-]{43}$/.test(key??''),'activation_credentials');
 await verifyMainCi(env,name);
 const roleVar=await gh('/variables/FBMN_PLATFORM_ROLES_RECEIPT',gt);
 need(roleVar?.name==='FBMN_PLATFORM_ROLES_RECEIPT','activation_role_receipt');
 const cfg=verifyRoleReceipt(JSON.parse(roleVar.value),key);
 const {ComputeClient,PreBuilt}=await import('@prisma/compute-sdk'),{createManagementApiClient}=await import('@prisma/management-api-sdk');
 const sdk=new ComputeClient(createManagementApiClient({token:pt}));
 const getApp=async id=>{const r=await sdk.showApp({appId:id});need(r.isOk(),'activation_provider_read');return r.value;};
 for(const [n,p] of Object.entries(roles)){
  const app=await getApp(p.serviceId);
  need(app.id===p.serviceId&&canonical(app.projectId)===canonical(p.projectId)&&app.name===n&&app.region==='ap-southeast-1'&&app.latestDeploymentId===p.deploymentId&&origin(app.appEndpointDomain)===p.origin,'activation_role_live');
  need((await requestStatus(p.origin,'/health')).value?.ok===true,'activation_role_live');
 }
 // The Node CI probe observed 200/ready while the one-shot activation
 // probe repeatedly failed. Use that verified HTTP runtime and bounded
 // retries; exact provider identity and both /health checks above remain.
 // The child receives no GitHub, Prisma, Turso or Resolver credentials.
 const checked=spawnSync('node',[new URL('./control-relay-readiness.mjs',import.meta.url).pathname],{
  env:{PATH:env.PATH,HOME:env.RUNNER_TEMP,CI:'true'},encoding:'utf8',timeout:75000,maxBuffer:16384
 });
 const readiness=parseProbeOutput(checked.stdout);
 console.log('FBMN Relay readiness '+JSON.stringify(readiness??{kind:'probe_failed'}));
 need(checked.status===0&&readiness?.kind==='ready'&&readiness.status===200,'activation_relay_ready');
 let record=readReceipt(null,env.GITHUB_SHA),exists=false;
 async function readState(){
  const x=await gh('/variables/'+receiptName,gt);if(x===null)return readReceipt(null,env.GITHUB_SHA);
  need(x.name===receiptName,'activation_receipt');return readReceipt(JSON.parse(x.value),env.GITHUB_SHA);
 }
 const x=await gh('/variables/'+receiptName,gt);
 if(x){need(x.name===receiptName,'activation_receipt');record=readReceipt(JSON.parse(x.value),env.GITHUB_SHA);exists=true;}
 async function retain(field,id){
  need(version(id)&&!record[field]&&JSON.stringify(await readState())===JSON.stringify(record),'activation_receipt_changed');
  const next={...record,[field]:id},body={name:receiptName,value:JSON.stringify(next)};
  await gh(exists?'/variables/'+receiptName:'/variables',gt,exists?'PATCH':'POST',body);
  exists=true;need(JSON.stringify(await readState())===JSON.stringify(next),'activation_receipt_write');record=next;
 }
 const temp=mkdtempSync(join(tmpdir(),'fbmn-control-activation-'));
 try{
  mkdirSync(join(temp,'home'));
  const child={PATH:env.PATH,HOME:join(temp,'home'),TMPDIR:temp,CI:'true',NO_COLOR:'1',PRISMA_SERVICE_TOKEN:pt,PRISMA_WORKSPACE_ID:workspace};
  const cli=platformCliPath(env.RUNNER_TEMP),call=(args,extra={})=>spawnSync('bun',[cli,...args],{cwd:temp,env:{...child,...extra},encoding:'utf8',timeout:90000,maxBuffer:4*1024*1024});
  const read=(args,phase)=>cliResult(call(args),phase);
  const service={id:pin.serviceId,projectId:'proj_'+pin.id,name,region:'ap-southeast-1'};
  async function current(allowRetired=false){
   const app=await getApp(pin.serviceId),live=app.latestDeploymentId;
   verifyLiveApiService(app,service,{id:live,origin:old.origin});
   const history=await sdk.listDeployments({appId:pin.serviceId});need(history.isOk(),'activation_version_read');
   const retired=validateHistory(history.value,live,record,allowRetired);
   const verified=await prepare(name,read,{id:live,origin:old.origin});need(canonical(verified.projectId)===pin.id,'activation_target');
   return {live,history:history.value,retired};
  }
  let before=await current(true);
  const modeFor=id=>id===record.business?'business':id===record.recovery?'recovery':'old';
  const sourceFor=id=>id===old.id?old.sourceSha:env.GITHUB_SHA;
  await probe(old.origin,sourceFor(before.live),modeFor(before.live)==='business',key);
  if(before.retired.length){
   // Exact stable successor and independent service/branch proof precede
   // any stop. Never stop unknown or current live versions.
   await verifyMainCi(env,name);
   for(const id of before.retired){
    await stopOwnedVersion(sdk,id,pin.serviceId,{expectedLive:old.id});
    console.log('FBMN retired Control auth version stopped '+id);
   }
   before=await current();
   need(before.live===old.id,'activation_predecessor');
   await probe(old.origin,old.sourceSha,false,key);
  }
  // No replacement of unknown provider variables. Existing values must match
  // the guarded activation entrypoint or the candidate refuses startup.
  const vars=()=>rows(read(['project','env','list','--project',service.projectId,'--role','production','--json'],'productionVariables'),'variables').map(v=>v.name??v.key);
  let names=vars();
  need(['DATABASE_URL','TURSO_AUTH_TOKEN','FBMN_CONTROL_SUPER_ADMINS_JSON'].every(k=>names.filter(v=>v===k).length===1)&&
   !names.some(k=>/^(FBMN_RELAY_|FBMN_CUSTOMER_RELAY_|FBMN_CUSTOMER_FCM_|FBMN_ADMIN_FCM_|FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS$)/.test(k)),'activation_variables');
  await verifyMainCi(env,name);
  for(const [k,v] of Object.entries({FBMN_RESOLVER_LOOKUP_KEY:key,FBMN_LINK_ORIGIN:roles['fbmn-resolver'].origin})){
   if(!names.includes(k)){need(call(['project','env','add',k,'--project',service.projectId,'--role','production','--json'],{[k]:v}).status===0,'activation_variable_write');}
  }
  names=vars();need(['FBMN_RESOLVER_LOOKUP_KEY','FBMN_LINK_ORIGIN'].every(k=>names.filter(v=>v===k).length===1),'activation_variables');
  const appPath=resolve(env.RUNNER_TEMP,'fbmn-production-api');
  async function advance(mode,predecessor){
   let state=await current();
   if(state.live===record[mode]){await probe(old.origin,env.GITHUB_SHA,mode==='business',key);return;}
   need(state.live===predecessor,'activation_predecessor');
   let id=record[mode];
   if(!id){
    await verifyMainCi(env,name);
    writeFileSync(join(appPath,'control-activation.json'),JSON.stringify({mode,sourceSha:env.GITHUB_SHA,...cfg}),{mode:0o600});
    const result=await sdk.deploy({appId:pin.serviceId,strategy:new PreBuilt({appPath,entrypoint:'control-activation-boot.mjs'}),portMapping:{http:8080},skipPromote:true,timeoutSeconds:180,signal:AbortSignal.timeout(240000)});
    need(result.isOk(),'activation_deploy_unknown');const v=result.value;id=v.deploymentId;
    need(version(id)&&v.appId===pin.serviceId&&canonical(v.projectId)===pin.id&&v.appName===name&&v.region==='ap-southeast-1'&&v.promoted===false,'activation_candidate_identity');
    console.log('FBMN Control '+mode+' candidate '+id);
    await retain(mode,id);
   }
   const detail=await sdk.showDeployment({deploymentId:id});
   need(detail.isOk()&&detail.value.id===id&&detail.value.serviceId===pin.serviceId&&detail.value.status!=='stopped','activation_candidate_identity');
   const endpoint=origin(detail.value.previewDomain);need(endpoint!==old.origin,'activation_candidate_identity');
   await probe(endpoint,env.GITHUB_SHA,mode==='business',key);
   await verifyMainCi(env,name);state=await current();need(state.live===predecessor,'activation_predecessor');
   const promoted=await sdk.promote({appId:pin.serviceId,deploymentId:id,timeoutSeconds:120,signal:AbortSignal.timeout(150000)});
   need(promoted.isOk(),'activation_promotion_unknown');
   state=await current();need(state.live===id,'activation_live_readback');await probe(old.origin,env.GITHUB_SHA,mode==='business',key);
   // Only retire the independently verified predecessor after stable proof.
   await stopOwnedVersion(sdk,predecessor,pin.serviceId,{expectedLive:id});
   console.log('FBMN Control '+mode+' live '+id);
  }
  if(before.live!==record.business){
   await advance('recovery',old.id);
   await advance('business',record.recovery);
  }
  const final=await current();need(final.live===record.business,'activation_live_readback');
  await probe(old.origin,env.GITHUB_SHA,true,key);
  const resolved=await requestStatus(roles['fbmn-resolver'].origin,'/api/v1/resolve',{body:{code:'NO-'+randomBytes(12).toString('hex').toUpperCase(),protocolVersion:1}});
  need(resolved.status===404,'activation_resolver_handoff');
  for(const predecessor of [old.id,record.recovery])await stopOwnedVersion(sdk,predecessor,pin.serviceId,{expectedLive:record.business});
  console.log('FBMN Control business activated '+JSON.stringify({sourceSha:env.GITHUB_SHA,origin:old.origin,serviceId:pin.serviceId,recoveryVersion:record.recovery,businessVersion:record.business,resolverHandoff:false,resolverUnknownCodeProbe:true,registrySeeded:false,orderActivated:false}));
 }finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main(process.env).catch(e=>{
 const code=typeof e?.message==='string'&&/^(?:activation_[a-z_]+(?:[0-9]{3})?|untrusted_context|main_ci_not_green|main_advanced|version_stop_[a-z_]+)$/.test(e.message)?e.message:'activation_failed';
 console.error('FBMN Control activation stopped: '+code);process.exitCode=1;
});
