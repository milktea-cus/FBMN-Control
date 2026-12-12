// Existing Relay readiness, read-only and independently pinned. Run under
// the same Node runtime that successfully observed the live ready response.
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
export const relayOrigin='https://n2bixfpxboeo1wg6u3kyc1v9.sin.prisma.build';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const known=new Set(['transport','http','content_type','body_size','json','not_ready','ready']);
export function parseProbeOutput(raw){
 try{
  const x=JSON.parse(raw);
  if(x&&Object.keys(x).sort().join(',')==='attempts,kind,status'&&Number.isInteger(x.attempts)&&x.attempts>=1&&x.attempts<=6&&
    Number.isInteger(x.status)&&x.status>=0&&x.status<=599&&known.has(x.kind)&&
    (x.kind!=='ready'||x.status===200))return x;
 }catch{}
 return null;
}
async function readReady(request){
 let status=0,reader;
 try{
  const r=await request(relayOrigin+'/readyz',{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});
  status=r.status;
  if(status!==200){await r.body?.cancel().catch(()=>{});return {status,kind:'http'};}
  if(r.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()!=='application/json'){
   await r.body?.cancel().catch(()=>{});return {status,kind:'content_type'};
  }
  reader=r.body?.getReader();if(!reader)return {status,kind:'json'};
  const chunks=[];let size=0;
  for(;;){const x=await reader.read();if(x.done)break;size+=x.value.byteLength;if(size>4096)return {status,kind:'body_size'};chunks.push(x.value);}
  let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return {status,kind:'json'};}
  return {status,kind:body&&typeof body==='object'&&!Array.isArray(body)&&body.status==='ready'?'ready':'not_ready'};
 }catch{return {status,kind:'transport'};}
 finally{if(reader){await reader.cancel().catch(()=>{});reader.releaseLock();}}
}
export async function verifyRelayReadiness({request=fetch,sleep=pause}={}){
 let result;
 for(let attempts=1;attempts<=6;attempts++){
  result={attempts,...await readReady(request)};
  if(result.kind==='ready')return result;
  if(attempts<6)await sleep(2000);
 }
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const result=await verifyRelayReadiness();
 // Never print provider response text, URL supplied by callers, or credentials.
 console.log(JSON.stringify(result));
 if(result.kind!=='ready')process.exitCode=1;
}
