// Incident-only, read-only evidence for the exact two active services.
// No command execution, secret reads from deployments, registry mutation,
// restarts, variable changes, or raw provider/HTTP response output.
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {verifyLiveApiService} from './production-api-service.mjs';
import {activation,verifyActivationReceipt,upgradeReceipt,verifyUpgradeHistory} from './order-upgrade-receipt.mjs';

const baseTargets=Object.freeze([
 Object.freeze({role:'order',id:'cps_mzp3zeom4lzm4lze5j4c71y3',projectId:'proj_ljz0slruw02mndemnp92loz2',name:'fbmn-order',region:'ap-southeast-1',
  live:'cpv_cdlekxuoe0i0bpivj0f5bp44',origin:'https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build',revision:'70d8402e09cd99091087e6cb14c18b15d4be6f9f'}),
 Object.freeze({role:'control',id:'cps_rzkrr02qigc09kqiezhjf5lz',projectId:'proj_efbzvt9xba8c7om7od49smet',name:'fbmn-control',region:'ap-southeast-1',
  live:'cpv_isib2dmgolb7nda8kedbapb7',origin:'https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build'})
]);
const patterns=Object.freeze({
 connectorUnavailable:/Control Connector unavailable; persistent NPP state retained/,
 apiListening:/\bFBMN API listening\b/,
 launchPortNormalized:/\bFBMN_ORDER_LAUNCH_PORT_NORMALIZED\b/,
 launchNeonNormalized:/\bFBMN_ORDER_LAUNCH_NEON_NORMALIZED\b/,
 runtimeRefused:/\bFBMN_ORDER_RUNTIME_REFUSED\b/,
 dbAuth:/\b(?:SQLITE_AUTH|LIBSQL_AUTH|P1000|P1010)\b/,
 dbTransport:/\b(?:HRANA_PROTO_ERROR|FETCH_FAILED|ECONNRESET|ECONNREFUSED|ETIMEDOUT|P1001|P1002|P1008|P1017)\b/,
 dbBusy:/\b(?:SQLITE_BUSY|SQLITE_LOCKED)\b/,
 dbSchema:/\b(?:SQLITE_ERROR|P2021|P2022)\b/,
 timeout:/\b(?:TimeoutError|timed out|timeout)\b/i,
 idleHint:/\b(?:scal(?:ed|ing) to zero|instance suspended|instance sleeping)\b/i,
 resumeHint:/\b(?:instance resumed|instance awakened)\b/i,
 exitHint:/\b(?:exited with code|SIGKILL|SIGTERM|out of memory)\b/i
});
export function classifyLiveLogs(raw,truncated=false){
 const counts=Object.fromEntries(Object.keys(patterns).map(k=>[k,0]));
 let terminal=false,malformed=false,providerError=false,records=0;
 const lines=raw.split(/\r?\n/);
 if(truncated)lines.pop();
 for(const line of lines){
  if(!line.trim())continue;
  let row;try{row=JSON.parse(line);}catch{malformed=true;continue;}
  if(row?.type==='terminal'){
   if(terminal||!['error','end'].includes(row.kind))malformed=true;
   terminal=true;providerError ||= row.kind==='error';continue;
  }
  if(terminal||row?.type!=='log'){malformed=true;continue;}
  const value=typeof row.text==='string'?row.text:typeof row.message==='string'?row.message:null;
  if(value===null){malformed=true;continue;}
  records++;
  for(const [key,re] of Object.entries(patterns))if(re.test(value))counts[key]++;
 }
 return {kind:providerError?'provider_error':terminal&&!truncated&&!malformed?'classified':'incomplete',truncated,records,counts};
}
async function bounded(response,limit){
 const reader=response.body?.getReader();if(!reader)return {raw:'',truncated:false};
 const decoder=new TextDecoder(),chunks=[];let size=0,truncated=false;
 try{
  for(;;){
   const next=await reader.read();if(next.done)break;
   const available=limit-size;
   if(next.value.byteLength>available){chunks.push(decoder.decode(next.value.subarray(0,available),{stream:true}));truncated=true;break;}
   chunks.push(decoder.decode(next.value,{stream:true}));size+=next.value.byteLength;
   if(size===limit){truncated=true;break;}
  }
  return {raw:chunks.join('')+decoder.decode(),truncated};
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
async function logs(target,token,request){
 let status=0;
 try{
  const r=await request('https://api.prisma.io/v1/deployments/'+target.live+'/logs',{
   method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),
   headers:{Authorization:'Bearer '+token,Accept:'application/x-ndjson, application/json'}});
  status=r.status;if(!r.ok){await r.body?.cancel().catch(()=>{});return {status,kind:'http'};}
  const page=await bounded(r,262144);
  return {status,...classifyLiveLogs(page.raw,page.truncated)};
 }catch{return {status,kind:'unavailable'};}
}
async function probe(target,path,request){
 const start=Date.now();let status=0;
 try{
  const r=await request(target.origin+path,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000),headers:{Accept:'application/json'}});
  status=r.status;const page=await bounded(r,4096);
  let b;try{if(!page.truncated)b=JSON.parse(page.raw);}catch{}
  const kind=b?.status==='ready'?'ready':b?.status==='not_ready'?'not_ready':b?.status==='ok'||b?.ok===true?'ok':
   b?.error==='not_found'?'not_found':/service (?:is )?not running/i.test(page.raw)?'not_running':!r.ok?'http_error':'unexpected';
  return {path,status,kind,elapsedMs:Date.now()-start,...(target.revision&&path==='/healthz'?{revisionMatches:r.headers.get('x-tando-revision')===target.revision}:{})};
 }catch{return {path,status,kind:'transport',elapsedMs:Date.now()-start};}
}
export function verifyAuditContext(env,event){
 if(env.GITHUB_REPOSITORY!=='milktea-cus/FBMN-Control'||env.GITHUB_REPOSITORY_ID!=='1489891113'||
    env.GITHUB_REPOSITORY_OWNER_ID!=='301684921'||env.GITHUB_ACTOR_ID!=='301684921'||env.GITHUB_REF!=='refs/heads/main'||
    env.GITHUB_EVENT_NAME!=='issue_comment'||env.GITHUB_RUN_ATTEMPT!=='1'||!/^[a-f0-9]{40}$/.test(env.GITHUB_SHA??'')||
    event?.action!=='created'||event.issue?.number!==1||event.issue.state!=='closed'||
    event.issue.pull_request?.url!=='https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1'||
    event.repository?.id!==1489891113||event.sender?.id!==301684921||event.comment?.user?.id!==301684921||
    event.comment.body!=='/audit fbmn order '+env.GITHUB_SHA)throw Error('audit_context');
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
// Use only protected receipt metadata written by the reviewed upgrade.
// Read it separately from the provider credential-bearing process.
export async function readAuditReceipt(env,event,request=fetch){
 verifyAuditContext(env,event);
 const token=env.FBMN_GITHUB_CONFIG_TOKEN;
 if(typeof token!=='string'||token.length<20)throw Error('audit_credential');
 async function get(repo,path,optional=false){
  const response=await request('https://api.github.com/repos/'+repo+path,{method:'GET',redirect:'error',
   signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'}});
  if(optional&&response.status===404){await response.body?.cancel();return null;}
  if(!response.ok){await response.body?.cancel();throw Error('audit_receipt_read');}
  return response.json();
 }
 const repo='milktea-cus/FBMN-Control',root='/environments/fbmn-instance-production/variables/';
 if((await get(repo,'/branches/main'))?.commit?.sha!==env.GITHUB_SHA)throw Error('audit_main_advanced');
 const original=await get(repo,root+'FBMN_ORDER_ACTIVATION_RECEIPT');
 if(original?.name!=='FBMN_ORDER_ACTIVATION_RECEIPT')throw Error('audit_activation');
 verifyActivationReceipt(JSON.parse(original.value));
 const v=await get(repo,root+'FBMN_ORDER_MAINTENANCE_RECEIPT',true);
 if(v===null)return null;
 if(v.name!=='FBMN_ORDER_MAINTENANCE_RECEIPT')throw Error('audit_receipt');
 const raw=JSON.parse(v.value),record=upgradeReceipt(raw,raw?.sourceSha);
 const pull=await get('milktea-cus/FBMN-Order','/pulls/31');
 if(pull?.number!==31||pull.merged!==true||pull.state!=='closed'||pull.base?.ref!=='main'||
    pull.base.repo?.id!==1487165614||pull.head?.repo?.id!==1487165614||pull.merge_commit_sha!==record.sourceSha)
   throw Error('audit_receipt_merge');
 return record;
}
export async function selectAuditTargets(sdk,receipt){
 if(receipt===null)return baseTargets;
 const r=upgradeReceipt(receipt,receipt?.sourceSha),order=baseTargets[0];
 const app=await sdk.showApp({appId:order.id,signal:AbortSignal.timeout(12000)});
 if(!app.isOk())throw Error('audit_app');
 const live=app.value.latestDeploymentId;
 if(live!==activation.business&&live!==r.candidate)throw Error('audit_deployment');
 verifyLiveApiService(app.value,order,{id:live,origin:order.origin});
 const history=await sdk.listDeployments({appId:order.id,signal:AbortSignal.timeout(12000)});
 if(!history.isOk())throw Error('audit_deployment');
 verifyUpgradeHistory(history.value,live,r);
 return [live===r.candidate?{...order,live,revision:r.sourceSha}:order,baseTargets[1]];
}
export async function auditLive({sdk,token,receipt=null,request=fetch,pause=sleep,emit=()=>{}}){
 if(typeof token!=='string'||token.length<20)throw Error('audit_credential');
 const targets=await selectAuditTargets(sdk,receipt);
 async function inspect(target){
  const a=await sdk.showApp({appId:target.id,signal:AbortSignal.timeout(12000)});
  if(!a.isOk())throw Error('audit_app');
  verifyLiveApiService(a.value,target,{id:target.live,origin:target.origin});
  const d=await sdk.showDeployment({deploymentId:target.live,signal:AbortSignal.timeout(12000)});
  if(!d.isOk()||d.value.id!==target.live||d.value.serviceId!==target.id)throw Error('audit_deployment');
  const status=['running','stopped','deploying','failed','pending','starting','stopping','ready'].includes(d.value.status)?d.value.status:'other';
  return {role:target.role,version:target.live,status};
 }
 // Verify both targets before any log or public probe; do not assume
 // provider running state proves an active process or a healthy database.
 const before=await Promise.all(targets.map(inspect));
 emit({phase:'provider_before',services:before});
 const logBefore=await Promise.all(targets.map(t=>logs(t,token,request)));
 emit({phase:'logs_before',services:targets.map((t,i)=>({role:t.role,...logBefore[i]}))});
 const rounds=[];
 for(const [index,delayMs] of [0,100000].entries()){
  if(delayMs)await pause(delayMs);
  const items=await Promise.all(targets.map(async t=>{
   // After our quiet period, issue each service's two readiness probes
   // consecutively. Neither the other service nor a health request may
   // insert a wait between them. Unrelated production traffic is uncontrolled.
   const readiness=await probe(t,'/readyz',request);
   const followUp=delayMs?await probe(t,'/readyz',request):null;
   const health=await probe(t,t.role==='order'?'/healthz':'/health',request);
   return {role:t.role,readiness,...(followUp?{followUp}:{}),health};
  }));
  const round={round:index+1,auditQuietMs:delayMs,items};rounds.push(round);emit({phase:'probe',...round});
 }
 const after=await Promise.all(targets.map(inspect));
 const logAfter=await Promise.all(targets.map(t=>logs(t,token,request)));
 emit({phase:'provider_after',services:after});
 emit({phase:'logs_after',services:targets.map((t,i)=>({role:t.role,...logAfter[i]}))});
 return {before,after,rounds,logBefore,logAfter};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const env=process.env,event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
  verifyAuditContext(env,event);
  const receiptPath=join(env.RUNNER_TEMP,'fbmn-order-audit-receipt.json');
  if(process.argv[2]==='--receipt-only'){
   const receipt=await readAuditReceipt(env,event);
   writeFileSync(receiptPath,JSON.stringify(receipt),{flag:'wx',mode:0o600});
   console.log('FBMN audit protected deployment receipt verified');
  }else{
  if(process.argv.length!==2)throw Error('audit_context');
  const receipt=JSON.parse(readFileSync(receiptPath,'utf8'));
  const token=env.FBMN_PRISMA_PROVISION_TOKEN;
  const {ComputeClient}=await import('@prisma/compute-sdk');
  const {createManagementApiClient}=await import('@prisma/management-api-sdk');
  const sdk=new ComputeClient(createManagementApiClient({token}));
  await auditLive({sdk,token,receipt,emit:data=>console.log('FBMN LIVE AUDIT '+JSON.stringify(data))});
  console.log('FBMN LIVE AUDIT completed (evidence only, not a readiness assertion)');
  }
 }catch{console.error('FBMN LIVE AUDIT refused or inspection unavailable');process.exitCode=1;}
}
