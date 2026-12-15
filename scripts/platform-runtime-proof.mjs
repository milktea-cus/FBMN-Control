// Validate the expected injected configuration before loading code that can
// connect to the database, initialize a schema, or send notifications.
import {createHash,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {verifyDirectoryProof} from './resolver-directory-proof.mjs';
export const roleKeys=Object.freeze({
 'fbmn-resolver':['FBMN_RESOLVER_LOOKUP_KEY'],
 'fbmn-relay':['FBMN_RELAY_DB_URL','FBMN_RELAY_DB_AUTH_TOKEN','FBMN_RELAY_WRAP_KEY','FBMN_RELAY_SCOPES_JSON','FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT'],
});
const need=(ok)=>{if(!ok)throw Error('role_configuration_mismatch');};
export function configurationDigest(role,values,salt){
 need(Object.hasOwn(roleKeys,role)&&/^[a-f0-9]{64}$/.test(salt??''));
 const entries=[...roleKeys[role]].sort().map(k=>{
  const value=values[k];need(typeof value==='string'&&value.length>0&&Buffer.byteLength(value)<=8192);
  return [k,value];
 });
 return createHash('sha256').update(JSON.stringify({role,salt,entries})).digest('hex');
}
export function verifyRuntimeProof(proof,env){
 need(proof&&['digest,role,salt,schema,sourceSha','digest,directoryProof,role,salt,schema,sourceSha'].includes(Object.keys(proof).sort().join(','))&&proof.schema===1&&/^[a-f0-9]{40}$/.test(proof.sourceSha??'')&&/^[a-f0-9]{64}$/.test(proof.digest??''));
 const actual=configurationDigest(proof.role,env,proof.salt);
 need(timingSafeEqual(Buffer.from(actual,'hex'),Buffer.from(proof.digest,'hex')));
 if(proof.role==='fbmn-resolver')verifyDirectoryProof(proof.directoryProof,env,'reader');
 else need(proof.directoryProof===undefined);
 return true;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const proof=JSON.parse(readFileSync(new URL('./provision-config.json',import.meta.url),'utf8'));
  verifyRuntimeProof(proof,process.env);
  await import(new URL('./index.mjs',import.meta.url).href);
 }catch{
  console.error('FBMN_ROLE_CONFIGURATION_REFUSED');process.exitCode=1;
 }
}
