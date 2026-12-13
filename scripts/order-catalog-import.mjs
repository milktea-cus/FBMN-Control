// One reviewed first-catalog operation. Reuse the existing Control Turso
// credential and Order importer; never copy the platform token between repos.
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {verifyMainCi} from "./prisma-service-prepare.mjs";
export const ORDER_SHA="443dbef6e3ecb94398e682420123450f355f3046";
export const PAYLOAD_SHA="cb8e437f3c2414a81db5fbc792b64eefbf96836e6a925ae47b7a7927e5040c6e";
const CONTROL="milktea-cus/FBMN-Control",ORDER="milktea-cus/FBMN-Order",OWNER=301684921;
const TARGET="libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io";
const need=(v,code)=>{if(!v)throw Error(code);};
export function authorize(env,event){
 const sha=env.GITHUB_SHA??"";
 need(/^[a-f0-9]{40}$/.test(sha)&&env.GITHUB_REPOSITORY===CONTROL&&
  env.GITHUB_REPOSITORY_ID==="1489891113"&&env.GITHUB_REPOSITORY_OWNER_ID===String(OWNER)&&
  env.GITHUB_ACTOR_ID===String(OWNER)&&env.GITHUB_REF==="refs/heads/main"&&
  env.GITHUB_RUN_ATTEMPT==="1"&&env.GITHUB_EVENT_NAME==="issue_comment"&&
  /^[0-9]{1,20}$/.test(env.GITHUB_RUN_ID??"")&&!env.GITHUB_HEAD_REF,"catalog_context");
 const r=event.repository??{},i=event.issue??{},c=event.comment??{};
 need(event.action==="created"&&r.id===1489891113&&r.full_name===CONTROL&&r.default_branch==="main"&&r.owner?.id===OWNER&&
  i.number===1&&i.state==="closed"&&i.pull_request?.url==="https://api.github.com/repos/"+CONTROL+"/pulls/1"&&
  c.body==="/catalog fbmn order "+sha+" "+ORDER_SHA+" "+PAYLOAD_SHA,"catalog_command");
 for(const a of [event.sender,c.user])need(a?.id===OWNER&&a.type==="User"&&a.login===env.GITHUB_ACTOR,"catalog_actor");
}
async function github(path,env){
 const r=await fetch("https://api.github.com/repos/"+path,{redirect:"error",signal:AbortSignal.timeout(15000),headers:{Authorization:"Bearer "+env.GH_TOKEN,Accept:"application/vnd.github+json"}});
 need(r.ok,"github_read_failed");return r.json();
}
async function verify(env){
 authorize(env,JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,"utf8")));
 await verifyMainCi(env,"fbmn-control");
 const repo=await github(ORDER,env);
 need(repo.id===1487165614&&repo.owner?.id===OWNER&&repo.default_branch==="main","order_identity");
 await verifyMainCi({...env,GITHUB_REPOSITORY:ORDER,GITHUB_SHA:ORDER_SHA},"fbmn-order");
 const pr=await github(ORDER+"/pulls/45",env);
 need(pr.merged===true&&pr.merge_commit_sha===ORDER_SHA&&pr.base?.ref==="main","order_review_missing");
 const manifest=JSON.parse(readFileSync(resolve(env.GITHUB_WORKSPACE,"reviewed-order/config/instance.json"),"utf8"));
 need(manifest.instanceId==="fbmn-order"&&manifest.backend?.tursoUrl===TARGET&&manifest.repository?.fullName===ORDER,"order_target");
}
export async function pollPayload(token,{request=fetch,clock=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),budget=120000}={}){
 const deadline=clock()+budget;
 while(clock()<deadline){
  try{
   const res=await request("https://fbmn-catalog-input.milktea-cus.workers.dev/v1/payload",{redirect:"error",signal:AbortSignal.timeout(Math.max(1,Math.min(15000,deadline-clock()))),headers:{Authorization:"Bearer "+token}});
   if(res.ok){
    const value=await res.text();
    need(clock()<=deadline&&value.length<=48000,"payload_invalid");return value.trim();
   }
   if(res.status!==403&&res.status!==503)break;
   await res.body?.cancel();
  }catch(e){
   if(e?.message==="payload_invalid")throw e;
   // Network or timeout: retry only within the same bounded polling window.
  }
  const remaining=deadline-clock();
  if(remaining>0)await sleep(Math.min(5000,remaining));
 }
 throw Error("payload_unavailable");
}
async function payload(env){
 const u=new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL??"");
 need(u.protocol==="https:"&&u.hostname.endsWith(".actions.githubusercontent.com")&&!u.username&&!u.password,"oidc_unavailable");
 u.searchParams.set("audience","fbmn-control-order-catalog");
 const r=await fetch(u,{redirect:"error",signal:AbortSignal.timeout(15000),headers:{Authorization:"Bearer "+env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}});
 need(r.ok,"oidc_unavailable");
 const token=(await r.json()).value;need(typeof token==="string"&&token.length<12000,"oidc_unavailable");
 return pollPayload(token);
}
// Keep platform API authority in the Control coordinator. The reviewed Order
// importer and its dependencies run in a child with only the exact DB JWT.
export function dbChildEnvironment(env){return {PATH:env.PATH??""};}
export function dbChildError(stderr){
 const allowed=/^(?:payload_[a-z_]+|schema_unverified|npp_paused|npp_state_invalid|group_conflict|sku_conflict|existing_conflict|partial_catalog_conflict|catalog_changed_since_backup|transaction_readback_failed|postcommit_readback_failed|before_effective_date|backup_unverified|db_scope|db_operation_failed)$/;
 const matches=String(stderr??"").split(/\r?\n/).map(s=>s.trim()).filter(s=>allowed.test(s));
 return matches.length===1?matches[0]:"db_operation_failed";
}
function dbOperation(env,input){
 const r=spawnSync(process.execPath,["--experimental-sqlite",new URL("./order-catalog-db.mjs",import.meta.url).pathname],{
  env:dbChildEnvironment(env),input:JSON.stringify({...input,workspace:env.GITHUB_WORKSPACE}),
  encoding:"utf8",timeout:90000,maxBuffer:65536
 });
 if(r.status!==0||r.error){
  throw Error(dbChildError(r.stderr));
 }
 const out=JSON.parse(r.stdout);
 need(out&&typeof out==="object"&&!Array.isArray(out),"db_operation_failed");
 return out;
}
export async function provider(token,request=fetch){
 const base="https://api.turso.tech/v1/organizations/milktea/databases";
 const nameOk=n=>n==="fbmn-order"||/^fbmn-order-cat-backup-[0-9]{1,20}$/.test(n);
 async function call(path,method="GET",body){
  const res=await request(base+path,{method,redirect:"error",signal:AbortSignal.timeout(20000),headers:{Authorization:"Bearer "+token,Accept:"application/json",...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
  need(res.ok,"provider_request_failed");return res.json();
 }
 async function info(name){
  need(nameOk(name),"provider_target_mismatch");
  const db=(await call("/"+name)).database;
  const group=db?.group??db?.Group,hostname=db?.Hostname??db?.hostname;
  need((db?.Name??db?.name)===name&&hostname===name+"-milktea.aws-ap-southeast-1.turso.io"&&typeof group==="string"&&/^[A-Za-z0-9_-]{1,100}$/.test(group),"provider_target_mismatch");
  return {name,hostname,group};
 }
 async function jwt(name,readOnly){
  need(nameOk(name)&&(readOnly||name==="fbmn-order"),"provider_target_mismatch");
  const t=(await call("/"+name+"/auth/tokens?expiration=1h&authorization="+(readOnly?"read-only":"full-access"),"POST",{})).jwt;
  need(typeof t==="string"&&t.length<=8192&&/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(t),"provider_token_invalid");return t;
 }
 async function backup(name,source){
  need(/^fbmn-order-cat-backup-[0-9]{1,20}$/.test(name)&&source.name==="fbmn-order"&&"libsql://"+source.hostname===TARGET,"provider_target_mismatch");
  await call("","POST",{name,group:source.group,seed:{type:"database",name:"fbmn-order"}});
  const actual=await info(name);
  need(actual.group===source.group,"provider_backup_mismatch");return actual;
 }
 return {info,jwt,backup};
}
async function main(env){
 await verify(env);
 if(process.argv[2]==="verify"){console.log("Exact Control and Order main CI verified");return;}
 const encoded=await payload(env);
 const token=env.FBMN_TURSO_PLATFORM_TOKEN;
 need(typeof token==="string"&&token.length>=16&&token.length<=8192&&token===token.trim()&&!/[\x00-\x20\x7f]/.test(token),"platform_token_missing");
 const p=await provider(token),source=await p.info("fbmn-order");
 const inspect=async(name,url)=>dbOperation(env,{mode:"inspect",encoded,url,token:await p.jwt(name,true)});
 const before=await inspect("fbmn-order",TARGET);
 need(/^[a-f0-9]{64}$/.test(before.fingerprint??"")&&Number.isSafeInteger(before.newRows)&&before.newRows>=0&&before.cartons===72,"db_operation_failed");
 // An exact existing catalog is verified without minting a write token.
 if(!before.newRows){console.log("FBMN catalog verified already present (no write): "+JSON.stringify({cartons:before.cartons,groups:before.groups,families:before.families,variants:before.variants}));return;}
 need(before.paused===0,"npp_paused");
 const name="fbmn-order-cat-backup-"+env.GITHUB_RUN_ID;
 await verify(env);
 const backup=await p.backup(name,source);
 console.log("Recovery copy created: "+name);
 const restored=await inspect(backup.name,"libsql://"+backup.hostname);
 need(restored.fingerprint===before.fingerprint,"backup_mismatch");
 console.log("Recovery copy verified: "+name);
 await verify(env);
 const receipt= dbOperation(env,{mode:"publish",encoded,url:TARGET,token:await p.jwt("fbmn-order",false),expectedCatalogDigest:before.fingerprint});
 need(receipt.cartons===72,"db_operation_failed");
 console.log("FBMN catalog verified: "+JSON.stringify({...receipt,backup:name}));

}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 main(process.env).catch(e=>{
  const code=typeof e?.message==="string"&&/^(?:catalog_context|catalog_command|catalog_actor|github_read_failed|github_token_missing|main_advanced|ci_read_failed|main_ci_not_green|order_identity|order_review_missing|order_target|oidc_unavailable|payload_unavailable|payload_invalid|payload_scope|platform_token_missing|db_operation_failed|db_scope|npp_state_invalid|backup_unverified|npp_paused|backup_mismatch|schema_unverified|provider_[a-z_]+|sku_conflict|existing_conflict|partial_catalog_conflict|group_conflict|catalog_changed_since_backup|transaction_readback_failed|postcommit_readback_failed|before_effective_date|payload_[a-z_]+)$/.test(e.message)?e.message:"provider_or_database_error";
  console.error("FBMN catalog stopped: "+code);process.exitCode=1;
 });
}
