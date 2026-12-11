import {createRequire} from 'node:module';
import {resolverConfig} from './config.mjs';
const require=createRequire(import.meta.url);
const {resolverService}=require('./resolver.js');
try{
 const {origin,key,playSigner}=resolverConfig(process.env);
 const server=resolverService(origin,key,fetch,playSigner);
 server.once('error',()=>{console.error('FBMN_RESOLVER_REFUSED');process.exit(1);});
 server.listen(8080,'0.0.0.0',()=>console.log('FBMN_RESOLVER_READY'));
 const stop=()=>server.close(()=>process.exit(0));
 process.once('SIGTERM',stop);process.once('SIGINT',stop);
}catch{console.error('FBMN_RESOLVER_REFUSED');process.exit(1);}
