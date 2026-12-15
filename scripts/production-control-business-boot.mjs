import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createClient} from '@libsql/client/web';
import {businessConfig,verifyBusinessSchema,businessServer} from './production-control-business.mjs';
const require=createRequire(import.meta.url);
const {createDb}=require('./dist/src/db.js');
const {ResolverDirectory}=require('./dist/src/resolver-directory.js');
const {RouteProjection}=require('./dist/src/route-projection.js');
async function main(){
 const plan=JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8'));
 const {config,admin,linkOrigin,resolverKey,directory:directoryConfig}=businessConfig(process.env,plan);
 const client=createClient(config);
 try{await verifyBusinessSchema(client,plan);}finally{client.close();}
 const db=createDb(config.url,config.authToken);
 let directoryClient;
 try{
  await db.instance.count();
  let projection;
  if(directoryConfig){
   directoryClient=createClient(directoryConfig);
   projection=new RouteProjection(db,new ResolverDirectory(directoryClient));
  }
  const {server,proof}=businessServer(db,plan,admin,linkOrigin,resolverKey,projection);
  server.once('error',()=>{directoryClient?.close();void db.$disconnect().finally(()=>process.exit(1));});
  server.listen(8080,'0.0.0.0',()=>{
   console.log('FBMN_CONTROL_BUSINESS_READY '+JSON.stringify(proof));
   // Registry read/poll endpoints remain available during a directory outage.
   // A configured projection is never removed; authority changes still require
   // its verified pre-commit fence. Cutover separately proves bootstrap.
   if(projection)void projection.bootstrap().then(()=>console.log('FBMN_RESOLVER_BOOTSTRAP_COMPLETE')).catch(()=>console.warn('FBMN_RESOLVER_BOOTSTRAP_UNAVAILABLE'));
  });
  const stop=()=>server.close(()=>{directoryClient?.close();void db.$disconnect().finally(()=>process.exit(0));});
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
 }catch(error){directoryClient?.close();await db.$disconnect();throw error;}
}
main().catch(()=>{console.error('FBMN_CONTROL_BUSINESS_REFUSED');process.exit(1);});
