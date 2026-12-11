// Initial real production API: the same reviewed HTTP/Prisma application is
// packaged, but its business routes remain closed until activation is reviewed.
// This entrypoint has no migration, seed, connector or push. Only the
// Control account-setup and read-only authenticated registry are enabled.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createClient} from '@libsql/client/web';
import {runtimeConfig,validatePlan,inspectFresh} from './first-schema-core.mjs';
const require=createRequire(import.meta.url);
const plan=validatePlan(JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8')));
const config=runtimeConfig(process.env,plan);
const {createDb}=require('./dist/src/db.js');
const {commissioningServer}=require('./dist/src/commissioning.js');
const {AdminAuth}=require('./dist/src/admin-auth.js');
// These are independently verified public origins, not credentials.
const controlOrigin='https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build';
const controlAuth='https://ep-mute-wave-bi3kijy9.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth';
function controlAdmin(env){
  const raw=env.FBMN_CONTROL_SUPER_ADMINS_JSON;
  if(typeof raw!=='string'||raw.length<1||raw.length>4096)throw Error('admin_config_required');
  const allowed=JSON.parse(raw);
  // Initial platform commissioning has exactly one explicitly provisioned admin.
  if(!Array.isArray(allowed)||allowed.length!==1||typeof allowed[0]?.subject!=='string'||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(allowed[0].subject))throw Error('admin_config_required');
  return new AdminAuth(controlAuth,controlOrigin,allowed);
}
async function main(){
 const admin=plan.instance==='fbmn-control'?controlAdmin(process.env):undefined;
 const client=createClient(config);
 try{
  const read=await client.transaction('read');
  try{
   if(await inspectFresh(read,plan)!=='INITIALIZED')throw Error('existing_schema_required');
   await read.commit();
  }finally{read.close();}
 }finally{client.close();}
 const db=createDb(plan.instance==='fbmn-control'?config.url:{port:8080,...config},config.authToken);
 try{
  const proof={status:'ready',instance:plan.instance,sourceSha:plan.sourceSha,schemaSha256:plan.sha256,businessEnabled:false,...(admin?{authEnabled:true}:{})};
  const {server,check}=commissioningServer(db,proof,admin);
  await check();
  server.once('error',()=>{void db.$disconnect().finally(()=>process.exit(1));});
  server.listen(8080,'0.0.0.0',()=>console.log('FBMN_PRODUCTION_API_READY '+JSON.stringify(proof)));
  const stop=()=>server.close(()=>{void db.$disconnect().finally(()=>process.exit(0));});
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
 }catch(error){await db.$disconnect();throw error;}
}
main().catch(()=>{console.error('FBMN_PRODUCTION_API_REFUSED');process.exit(1);});
