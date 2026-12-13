// DB child: never receives platform/API/GitHub/OIDC credentials.
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {PAYLOAD_SHA} from "./order-catalog-import.mjs";
const TARGET="libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io";
const need=(v,c)=>{if(!v)throw Error(c);};
export function validateDbInput(i){
 need(i&&typeof i.workspace==="string"&&["inspect","publish"].includes(i.mode)&&
  typeof i.token==="string"&&i.token.length<=8192&&/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(i.token)&&
  (i.url===TARGET||i.mode==="inspect"&&/^libsql:\/\/fbmn-order-cat-backup-[0-9]{1,20}-milktea\.aws-ap-southeast-1\.turso\.io$/.test(i.url)),"db_scope");
 if(i.mode==="publish")need(/^[a-f0-9]{64}$/.test(i.expectedCatalogDigest??""),"backup_unverified");
}
async function main(){
 const raw=readFileSync(0,"utf8");need(raw.length<=100000,"db_scope");
 const input=JSON.parse(raw);validateDbInput(input);
 const dir=resolve(input.workspace,"reviewed-order/backend");
 const imp=await import(pathToFileURL(dir+"/scripts/fbmn-catalog-import.mjs").href);
 const {baselinePlan}=await import(pathToFileURL(dir+"/scripts/fbmn-baseline.mjs").href);
 const {createClient}=createRequire(dir+"/package.json")("@libsql/client");
 const data=imp.decodePayload(input.encoded,PAYLOAD_SHA);
 need(data.effectiveDate==="2026-12-13"&&data.rows.length===72,"payload_scope");
 const plan=baselinePlan(),db=createClient({url:input.url,authToken:input.token});
 try{
  if(input.mode==="publish"){
   const receipt=await imp.operate(db,data,"publish",plan,{expectedCatalogDigest:input.expectedCatalogDigest});
   console.log(JSON.stringify(receipt));
  }else{
   const snapshot=await imp.readCatalog(db,plan),p=imp.desired(data,snapshot,"publish");
   console.log(JSON.stringify({fingerprint:imp.catalogDigest(snapshot),paused:snapshot.nppAccess.paused,cartons:p.cartons,groups:p.groups,families:p.families,variants:p.variants,newRows:Object.values(p.inserts).reduce((n,a)=>n+a.length,0)}));
  }
 }finally{db.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(e=>{
 const code=/^(?:payload_[a-z_]+|schema_unverified|npp_paused|npp_state_invalid|group_conflict|sku_conflict|existing_conflict|partial_catalog_conflict|catalog_changed_since_backup|transaction_readback_failed|postcommit_readback_failed|before_effective_date|backup_unverified|db_scope)$/.test(e?.message??"")?e.message:"db_operation_failed";
 console.error(code);process.exitCode=1;
});
