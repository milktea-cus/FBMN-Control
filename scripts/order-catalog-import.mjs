// One reviewed first-catalog operation. Reuse the existing Control Turso
// credential and Order importer; never copy the platform token between repos.
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {createRequire} from "node:module";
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
async function payload(env){
 const u=new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL??"");
 need(u.protocol==="https:"&&u.hostname.endsWith(".actions.githubusercontent.com")&&!u.username&&!u.password,"oidc_unavailable");
 u.searchParams.set("audience","fbmn-control-order-catalog");
 const r=await fetch(u,{redirect:"error",signal:AbortSignal.timeout(15000),headers:{Authorization:"Bearer "+env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}});
 need(r.ok,"oidc_unavailable");
 const token=(await r.json()).value;need(typeof token==="string"&&token.length<12000,"oidc_unavailable");
 const deadline=Date.now()+120000;
 do{
  const res=await fetch("https://fbmn-catalog-input.milktea-cus.workers.dev/v1/payload",{redirect:"error",signal:AbortSignal.timeout(10000),headers:{Authorization:"Bearer "+token}});
  if(res.ok){const value=await res.text();need(value.length<=48000,"payload_invalid");return value.trim();}
  if(res.status!==403&&res.status!==503)break;
  await new Promise(r=>setTimeout(r,5000));
 }while(Date.now()<deadline);
 throw Error("payload_unavailable");
}
async function main(env){
 await verify(env);
 if(process.argv[2]==="verify"){console.log("Exact Control and Order main CI verified");return;}
 const dir=resolve(env.GITHUB_WORKSPACE,"reviewed-order/backend");
 const imp=await import(pathToFileURL(dir+"/scripts/fbmn-catalog-import.mjs").href);
 const {baselinePlan}=await import(pathToFileURL(dir+"/scripts/fbmn-baseline.mjs").href);
 const {createClient}=createRequire(dir+"/package.json")("@libsql/client");
 const data=imp.decodePayload(await payload(env),PAYLOAD_SHA);
 // Source table effective 2027-01-01; owner explicitly authorized immediate
 // display/ordering on 2026-12-13. Private payload records that release date.
 need(data.effectiveDate==="2026-12-13"&&data.rows.length===72,"payload_scope");
 const token=env.FBMN_TURSO_PLATFORM_TOKEN;
 need(typeof token==="string"&&token.length>=16&&token.length<=8192&&token===token.trim()&&!/[\x00-\x20\x7f]/.test(token),"platform_token_missing");
 const p=await imp.provider(token),source=await p.info("fbmn-order"),plan=baselinePlan();
 const ro=createClient({url:TARGET,authToken:await p.jwt("fbmn-order",true)});
 let before;
 try{before=await imp.readCatalog(ro,plan);}finally{ro.close();}
 need(before.nppAccess.paused===0,"npp_paused");
 const proposed=imp.desired(data,before,"publish");
 const rows=Object.values(proposed.inserts).reduce((n,a)=>n+a.length,0);
 if(!rows){console.log("FBMN catalog already present: "+JSON.stringify({cartons:proposed.cartons,groups:proposed.groups,families:proposed.families,variants:proposed.variants}));return;}
 // Existing reviewed backup mechanism: recovery copy only, not a production
 // service. No writes before verified catalog and lifecycle readback.
 const name="fbmn-order-cat-backup-"+env.GITHUB_RUN_ID;
 await verify(env);
 const backup=await p.backup(name,source);
 console.log("Recovery copy created: "+name);
 const copy=createClient({url:"libsql://"+backup.hostname,authToken:await p.jwt(backup.name,true)});
 let restored;try{restored=await imp.readCatalog(copy,plan);}finally{copy.close();}
 const fingerprint=imp.catalogDigest(before);
 need(imp.catalogDigest(restored)===fingerprint,"backup_mismatch");
 console.log("Recovery copy verified");
 await verify(env);
 const rw=createClient({url:TARGET,authToken:await p.jwt("fbmn-order",false)});
 try{
  const receipt=await imp.operate(rw,data,"publish",plan,{expectedCatalogDigest:fingerprint});
  console.log("FBMN catalog verified: "+JSON.stringify({...receipt,backup:name}));
 }finally{rw.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 main(process.env).catch(e=>{
  const code=typeof e?.message==="string"&&/^(?:catalog_context|catalog_command|catalog_actor|github_read_failed|github_token_missing|main_advanced|ci_read_failed|main_ci_not_green|order_identity|order_review_missing|order_target|oidc_unavailable|payload_unavailable|payload_invalid|payload_scope|platform_token_missing|npp_paused|backup_mismatch|schema_unverified|provider_[a-z_]+|sku_conflict|existing_conflict|partial_catalog_conflict|group_conflict|catalog_changed_since_backup|transaction_readback_failed|postcommit_readback_failed|before_effective_date|payload_[a-z_]+)$/.test(e.message)?e.message:"provider_or_database_error";
  console.error("FBMN catalog stopped: "+code);process.exitCode=1;
 });
}
