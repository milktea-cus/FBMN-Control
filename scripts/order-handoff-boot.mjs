// Reviewed immutable wrapper: prove injected configuration equals the
// independently retained values before either Order entrypoint can touch DB.
import {createHash,timingSafeEqual,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const keys=Object.freeze(['FBMN_PRODUCTION_ENABLED','FBMN_EXPECTED_TURSO_URL',
 'FBMN_EXPECTED_NEON_AUTH_URL','FBMN_EXPECTED_AUTH_ORIGIN','FBMN_EXPECTED_IMAGE_ORIGIN',
 'FBMN_CONTROL_ORIGIN','FBMN_CUSTOMER_RELAY_ORIGIN','FBMN_CUSTOMER_RELAY_TOKEN',
 'FBMN_CONTROL_WRAP_KEY','FBMN_WEB_PUSH_EDGE_KEY','FBMN_WEB_PUSH_VAPID_JWK'].sort());
const fail=()=>Error('order_configuration_mismatch');
const modes=['recovery','business'];
function digest(mode,sourceSha,salt,env){
 const entries=keys.map(k=>{
  const v=env[k];if(typeof v!=='string'||!v||Buffer.byteLength(v)>8192)throw fail();
  return [k,v];
 });
 return createHash('sha256').update(JSON.stringify({mode,sourceSha,salt,entries})).digest('hex');
}
export function makeHandoffProof(mode,sourceSha,env){
 if(!modes.includes(mode)||! /^[a-f0-9]{40}$/.test(sourceSha))throw fail();
 const salt=randomBytes(32).toString('hex');
 return {schema:1,mode,sourceSha,salt,digest:digest(mode,sourceSha,salt,env)};
}
export function verifyHandoffProof(proof,plan,env){
 if(!proof||Object.keys(proof).sort().join(',')!=='digest,mode,salt,schema,sourceSha'||
  proof.schema!==1||!modes.includes(proof.mode)||! /^[a-f0-9]{40}$/.test(proof.sourceSha??'')||
  ! /^[a-f0-9]{64}$/.test(proof.salt??'')||! /^[a-f0-9]{64}$/.test(proof.digest??'')||
  plan?.instance!=='fbmn-order'||plan.sourceSha!==proof.sourceSha)throw fail();
 const actual=digest(proof.mode,proof.sourceSha,proof.salt,env);
 if(!timingSafeEqual(Buffer.from(actual,'hex'),Buffer.from(proof.digest,'hex')))throw fail();
 return proof.mode;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const proof=JSON.parse(readFileSync(new URL('./order-handoff-proof.json',import.meta.url),'utf8'));
  const plan=JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8'));
  const mode=verifyHandoffProof(proof,plan,process.env);
  await import(new URL('./order-'+mode+'.mjs',import.meta.url).href);
 }catch{console.error('FBMN_ORDER_CONFIGURATION_REFUSED');process.exitCode=1;}
}
