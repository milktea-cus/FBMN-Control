// Shared platform scheduler. No public forwarding endpoint, caller-provided
// destination, DB credential, signing key or identity data. Only reviewed
// production targets may be added here. The NPP authenticates actual Control
// operations; the public input-free wake route has no caller authority.
const control='https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build';
const targets=Object.freeze([Object.freeze({id:'fbmn-order',origin:'https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build'})]);
async function exactResponse(url,method,status,expected,request,timeout){
 let reader;
 try{
  // Workers at compatibility_date 2025-12-01 reject redirect:'error'
  // before sending. Manual never follows Location; exact status rejects 3xx.
  const r=await request(url,{method,redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(timeout),headers:{Accept:'application/json'}});
  if(r.status!==status||r.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()!=='application/json'){
   await r.body?.cancel().catch(()=>{});return false;
  }
  reader=r.body?.getReader();if(!reader)return false;
  let size=0;const chunks=[];
  for(;;){const x=await reader.read();if(x.done)break;size+=x.value.byteLength;if(size>1024)return false;chunks.push(x.value);}
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  const value=JSON.parse(new TextDecoder().decode(bytes));
  return value&&Object.keys(value).length===1&&value.status===expected;
 }catch{return false;}
 finally{if(reader){await reader.cancel().catch(()=>{});reader.releaseLock();}}
}
export async function runSchedule(request=fetch){
 // Warm Control's read-only DB connection; a transient failed read is safe
 // to retry once. Never gate the NPP attempt solely on this probe.
 let controlReady=await exactResponse(control+'/readyz','GET',200,'ready',request,4000);
 if(!controlReady)controlReady=await exactResponse(control+'/readyz','GET',200,'ready',request,4000);
 const instances=await Promise.all(targets.map(async t=>({id:t.id,
  synced:await exactResponse(t.origin+'/maintenance/tick','POST',200,'synced',request,47000)})));
 return {controlReady,instances};
}
export default {
 fetch(){return new Response('Not found',{status:404,headers:{'Cache-Control':'no-store'}});},
 async scheduled(controller,env,ctx){
  if(controller.cron!=='* * * * *')throw Error('maintenance_schedule_mismatch');
  const result=await runSchedule();
  console.log('FBMN maintenance '+JSON.stringify(result));
  if(!result.controlReady||result.instances.some(x=>!x.synced))throw Error('maintenance_retry_next_tick');
 }
};
