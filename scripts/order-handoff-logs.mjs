// Read only the exact provider-owned deployment's logs, bounded and classified.
// Never emit provider lines, arbitrary JSON, credentials or stack traces.
const markers=Object.freeze({
 bootStarted:/\bFBMN_ORDER_BOOT_STARTED\b/,
 configVerified:/\bFBMN_ORDER_CONFIGURATION_VERIFIED\b/,
 configRefused:/\bFBMN_ORDER_CONFIGURATION_REFUSED\b/,
 runtimeRefused:/\bFBMN_ORDER_RUNTIME_REFUSED\b/,
 recoveryReady:/\bFBMN_ORDER_RECOVERY_READY\b/,
 businessReady:/\bFBMN API listening\b/,
 moduleFailure:/\b(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find module|Cannot find package)\b/i,
 bindFailure:/\b(?:EADDRINUSE|EACCES|wrong port|bind(?:ing)? to localhost)\b/i,
 databaseFailure:/\b(?:SQLITE_AUTH|SQLITE_CANTOPEN|SQLITE_BUSY|LIBSQL_AUTH|HRANA_PROTO_ERROR)\b/i,
 timeout:/\b(?:ETIMEDOUT|TimeoutError|timed out)\b/i
});
export function classifyOrderLogs(raw){
 return Object.fromEntries(Object.entries(markers).map(([k,v])=>[k,v.test(raw)]));
}
// Inspect the documented NDJSON terminal separately from log payloads.
export function classifyOrderLogPage(raw,truncated){
 const lines=raw.split(/\r?\n/);
 if(truncated)lines.pop(); // a capped final record may be incomplete
 const logLines=[];
 let terminal=false,malformed=false;
 for(const line of lines){
  if(!line.trim())continue;
  let record;try{record=JSON.parse(line);}catch{malformed=true;continue;}
  if(record?.type==='terminal'){
   if(record.kind==='error')return {kind:'provider_error',truncated};
   if(terminal)malformed=true;
   terminal=true;
  }else if(record?.type==='log'&&!terminal)logLines.push(line);
  else malformed=true;
 }
 return {kind:terminal&&!truncated&&!malformed?'classified':'incomplete',truncated,
  records:logLines.length,markers:classifyOrderLogs(logLines.join('\n'))};
}
export async function readOrderLogs(id,token,request=fetch){
 if(!/^cpv_[a-z0-9]+$/.test(id??'')||typeof token!=='string'||token.length<20)throw Error('order_log_input');
 let reader,status=0;
 try{
  const r=await request('https://api.prisma.io/v1/deployments/'+id+'/logs',{method:'GET',redirect:'error',signal:AbortSignal.timeout(12000),
   headers:{Authorization:'Bearer '+token,Accept:'application/x-ndjson, application/json'}});
  status=r.status;
  if(!r.ok){await r.body?.cancel().catch(()=>{});return {status,kind:'http'};}
  reader=r.body?.getReader();if(!reader)return {status,kind:'empty'};
  const decoder=new TextDecoder(),chunks=[];let size=0,truncated=false;
  for(;;){
   const next=await reader.read();if(next.done)break;
   const remaining=262144-size;
   if(next.value.byteLength>remaining){chunks.push(decoder.decode(next.value.subarray(0,remaining),{stream:true}));truncated=true;break;}
   chunks.push(decoder.decode(next.value,{stream:true}));size+=next.value.byteLength;
   if(size===262144){truncated=true;break;}
  }
  const raw=chunks.join('')+decoder.decode();
  return {status,...classifyOrderLogPage(raw,truncated)};
 }catch{return {status,kind:'unavailable'};}
 finally{if(reader){await reader.cancel().catch(()=>{});reader.releaseLock();}}
}
