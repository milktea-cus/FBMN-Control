import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createClient} from '@libsql/client/web';
import {businessConfig,verifyBusinessSchema,businessServer} from './production-control-business.mjs';
const require=createRequire(import.meta.url);
const {createDb}=require('./dist/src/db.js');
async function main(){
 const plan=JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8'));
 const {config,admin,linkOrigin,resolverKey}=businessConfig(process.env,plan);
 const client=createClient(config);
 try{await verifyBusinessSchema(client,plan);}finally{client.close();}
 const db=createDb(config.url,config.authToken);
 try{
  await db.instance.count();
  const {server,proof}=businessServer(db,plan,admin,linkOrigin,resolverKey);
  server.once('error',()=>{void db.$disconnect().finally(()=>process.exit(1));});
  server.listen(8080,'0.0.0.0',()=>console.log('FBMN_CONTROL_BUSINESS_READY '+JSON.stringify(proof)));
  const stop=()=>server.close(()=>{void db.$disconnect().finally(()=>process.exit(0));});
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
 }catch(error){await db.$disconnect();throw error;}
}
main().catch(()=>{console.error('FBMN_CONTROL_BUSINESS_REFUSED');process.exit(1);});
