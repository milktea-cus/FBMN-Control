// Only this build's production version can initialize the exact pinned DB.
// HTTP has no mutation routes, and never handles credentials or SQL.
import {createClient} from '@libsql/client/web';
import {initializeFresh,runtimeConfig,healthResponse} from './first-schema-core.mjs';
import plan from './plan.mjs';
async function main(){
 const config=runtimeConfig(process.env,plan);
 let receipt=null;
 const server=Bun.serve({hostname:'0.0.0.0',port:8080,fetch:req=>healthResponse(req.method,new URL(req.url).pathname,receipt)});
 const db=createClient(config);
 try{
  receipt=await initializeFresh(db,plan);
  console.log('FBMN_FIRST_SCHEMA_READY '+JSON.stringify(receipt));
 }catch{
  server.stop(true);throw Error('first_schema_refused');
 }finally{db.close();}
}
main().catch(()=>{console.error('FBMN_FIRST_SCHEMA_REFUSED');process.exit(1);});
