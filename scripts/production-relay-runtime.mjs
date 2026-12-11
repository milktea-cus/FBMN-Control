import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {Relay,relayService}=require('./relay.js');
const plan=JSON.parse(readFileSync(new URL('./schema.json',import.meta.url),'utf8'));
const wanted=plan.schema,hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const query="SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE substr(name,1,7) != 'sqlite_' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END,name";
if(!Array.isArray(wanted)||hash(wanted)!==plan.sha256||wanted.some(x=>!['table','index'].includes(x.type)||!/^relay_[a-z_]+$/.test(x.name)||typeof x.sql!=='string'))throw Error('relay_schema_refused');
async function inspect(db){
 const rows=(await db.execute(query)).rows.map(({type,name,tbl_name,sql})=>({type,name,tbl_name,sql}));
 if(!rows.length){
  if(Number((await db.execute('SELECT count(*) AS n FROM sqlite_schema')).rows[0]?.n)!==0)throw Error('relay_schema_refused');
  return false;
 }
 if(JSON.stringify(rows)!==JSON.stringify(wanted))throw Error('relay_schema_refused');
 return true;
}
// Only a truly empty dedicated DB may be initialized; existing schema and data
// are never rewritten. Recheck under the write transaction to avoid races.
export async function ensureRelaySchema(client){
 const read=await client.transaction('read');let exists;
 try{exists=await inspect(read);await read.commit();}finally{read.close();}
 if(exists)return;
 const tx=await client.transaction('write');
 try{
  if(!await inspect(tx))for(const row of wanted)await tx.execute(row.sql);
  if(!await inspect(tx))throw Error('relay_schema_refused');
  await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}finally{tx.close();}
 const verify=await client.transaction('read');
 try{if(!await inspect(verify))throw Error('relay_schema_refused');await verify.commit();}finally{verify.close();}
}
export function relayRuntime(client,config){
 const relay=new Relay(client,config.scopes,config.wrapKey,config.sender);
 const ready=async()=>{await client.execute('SELECT installation_id FROM relay_registration LIMIT 1');};
 return {relay,ready,server:relayService(relay,ready)};
}
// At most one drainOnce per process; lease/CAS in Relay protects concurrency
// across overlapping provider instances. No raw token/error ever goes to logs.
export function startDrainer(relay,{delay=1000,workDelay=100,onError=()=>{}}={}){
 let stopped=false,timer,pending;
 const run=()=>{
  if(stopped)return;
  pending=(async()=>{
   let wait=delay;
   try{if(await relay.drainOnce())wait=workDelay;}catch{onError();}
   if(!stopped)timer=setTimeout(run,wait);
  })();
 };
 run();
 return {async stop(){stopped=true;clearTimeout(timer);await pending;}};
}
