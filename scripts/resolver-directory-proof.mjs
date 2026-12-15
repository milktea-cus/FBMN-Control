// Separate proof preserves the historical Resolver lookup-key receipt.
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
export const directoryUrl='libsql://fbmn-resolver-milktea.aws-ap-southeast-1.turso.io';
export const directoryKeys=['FBMN_RESOLVER_DB_URL','FBMN_RESOLVER_DB_AUTH_TOKEN'];
const need=ok=>{if(!ok)throw Error('resolver_directory_configuration');};
export const tokenOk=v=>typeof v==='string'&&v.length>=20&&v.length<=8192&&v===v.trim();
function digest(role,env,salt){
 need(['writer','reader'].includes(role)&&/^[a-f0-9]{64}$/.test(salt??'')&&env.FBMN_RESOLVER_DB_URL===directoryUrl&&tokenOk(env.FBMN_RESOLVER_DB_AUTH_TOKEN)&&env.FBMN_RESOLVER_DB_AUTH_TOKEN!==env.FBMN_RESOLVER_LOOKUP_KEY&&env.FBMN_RESOLVER_DB_AUTH_TOKEN!==env.TURSO_AUTH_TOKEN);
 return createHash('sha256').update(JSON.stringify({role,salt,entries:directoryKeys.map(k=>[k,env[k]])})).digest('hex');
}
export function directoryProof(role,env,salt=randomBytes(32).toString('hex')){
 return {role,salt,digest:digest(role,env,salt)};
}
export function verifyDirectoryProof(proof,env,role){
 const configured=directoryKeys.some(k=>env[k]!==undefined);
 if(!configured&&proof===undefined)return;
 need(proof&&Object.keys(proof).sort().join(',')==='digest,role,salt'&&proof.role===role&&/^[a-f0-9]{64}$/.test(proof.digest??''));
 need(timingSafeEqual(Buffer.from(proof.digest,'hex'),Buffer.from(digest(role,env,proof.salt),'hex')));
}
