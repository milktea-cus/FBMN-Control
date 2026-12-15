import {createRequire} from 'node:module';
import {resolverConfig} from './config.mjs';
const require=createRequire(import.meta.url);
const {resolverService}=require('./resolver.js');
const {ResolverDirectory,verifyDirectory}=require('./resolver-directory.js');
async function main(){
 const {origin,key,playSigner,directory:config}=resolverConfig(process.env);
 let client;
 try{
  if(config){client=require('@libsql/client/web').createClient(config);await verifyDirectory(client);}
  const server=resolverService(origin,key,fetch,playSigner,client?new ResolverDirectory(client):undefined);
  server.once('error',()=>{client?.close();console.error('FBMN_RESOLVER_REFUSED');process.exit(1);});
  server.listen(8080,'0.0.0.0',()=>console.log(config?'FBMN_RESOLVER_DIRECTORY_READY':'FBMN_RESOLVER_READY'));
  const stop=()=>server.close(()=>{client?.close();process.exit(0);});
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
 }catch(error){client?.close();throw error;}
}
main().catch(()=>{console.error('FBMN_RESOLVER_REFUSED');process.exit(1);});
