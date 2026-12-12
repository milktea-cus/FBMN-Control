// Read only the exact provider-owned deployment's logs, bounded and classified.
// Never emit provider lines, arbitrary JSON, credentials or stack traces.
import {captureOrderLog,incidentVersion} from './order-log-seal.mjs';
const markers=Object.freeze({
 bootStarted:/\bFBMN_ORDER_BOOT_STARTED\b/,
 configVerified:/\bFBMN_ORDER_CONFIGURATION_VERIFIED\b/,
 configRefused:/\bFBMN_ORDER_CONFIGURATION_REFUSED\b/,
 runtimeRefused:/\bFBMN_ORDER_RUNTIME_REFUSED\b/,
 recoveryReady:/\bFBMN_ORDER_RECOVERY_READY\b/,
 businessReady:/\bFBMN API listening\b/,
 moduleFailure:/\b(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find module|Cannot find package|Could not resolve)\b/i,
 bindFailure:/\b(?:EADDRINUSE|EACCES|wrong port|bind(?:ing)? to localhost)\b/i,
 databaseFailure:/\b(?:SQLITE_AUTH|SQLITE_CANTOPEN|SQLITE_BUSY|LIBSQL_AUTH|HRANA_PROTO_ERROR)\b/i,
 timeout:/\b(?:ETIMEDOUT|TimeoutError|timed out)\b/i
});
export function classifyOrderLogs(raw){
 return Object.fromEntries(Object.entries(markers).map(([k,v])=>[k,v.test(raw)]));
}
// Finite vocabulary only: application/provider text and arbitrary identifiers
// never leave this classifier. Known source basenames plus numeric locations
// distinguish import/config/schema/ORM faults without publishing a stack.
export function orderRuntimeEvidence(text){
 const exceptions=['TypeError','ReferenceError','SyntaxError','RangeError','CompileError','RuntimeError','OutOfMemoryError']
  .filter(name=>new RegExp('\\b'+name+'\\b').test(text));
 const signals=['SIGKILL','SIGSEGV','SIGABRT','SIGTERM'].filter(name=>text.includes(name));
 const exitCodes=[...new Set([...text.matchAll(/\bexit(?:ed)?(?:\s+with)?(?:\s+(?:exit\s+)?code|\s+status)[:=\s]+([0-9]{1,3})\b/gi)].map(m=>Number(m[1])).filter(n=>n<=255))].slice(0,8);
 const allowed=new Set(['order-runtime-boot.mjs','order-recovery.mjs','order-business.mjs','order-handoff-boot.mjs',
  'index.js','public-runtime.js','control-connector.js','db.js','config.js','server.js','bootstrap.js','http.js','web.js','library.js','wasm.js']);
 const frames=[];
 for(const m of text.matchAll(/(?:^|[\s/\\(])([a-z][a-z0-9.-]*\.(?:mjs|js)):(\d{1,6}):(\d{1,6})(?=[\s),]|$)/g)){
  if(!allowed.has(m[1]))continue;
  const frame={file:m[1],line:Number(m[2]),column:Number(m[3])};
  if(!frames.some(x=>x.file===frame.file&&x.line===frame.line&&x.column===frame.column))frames.push(frame);
  if(frames.length===16)break;
 }
 const flags={
  outOfMemory:/out of memory|heap limit|allocation fail|oom.?kill/i.test(text),
  nativeCrash:/segmentation fault|core dumped|illegal instruction|panic:/i.test(text),
  unhandledPromise:/unhandled.?rejection|unhandled promise/i.test(text),
  unsupportedFeature:/not implemented|unsupported (?:syscall|operation|platform)/i.test(text),
  missingFile:/\bENOENT\b|no such file or directory/i.test(text),
  wasmFailure:/WebAssembly\.(?:CompileError|RuntimeError)|wasm.*(?:failed|error)/i.test(text),
  startupMethodMissing:/startOrderRuntime[^\n]{0,80}not a function/i.test(text)
 };
 return {exceptions,signals,exitCodes,frames,flags};
}
// Inspect the pinned SDK's NDJSON log.text and terminal records separately.
export function classifyOrderLogPage(raw,truncated){
 const lines=raw.split(/\r?\n/);
 if(truncated)lines.pop();
 const logTexts=[];
 let terminal=false,malformed=false;
 for(const line of lines){
  if(!line.trim())continue;
  let record;try{record=JSON.parse(line);}catch{malformed=true;continue;}
  if(record?.type==='terminal'){
   if(record.kind==='error')return {kind:'provider_error',truncated};
   if(terminal||record.kind!=='end')malformed=true;
   terminal=true;
  }else if(record?.type==='log'&&!terminal){
   // Legacy fixtures used message; actual pinned SDK uses text. Neither value
   // is ever returned. Keep diagnostic compatibility for retained log pages.
   const text=typeof record.text==='string'?record.text:typeof record.message==='string'?record.message:null;
   if(text===null){malformed=true;continue;}
   logTexts.push(text);
  }else malformed=true;
 }
 const text=logTexts.join('\n');
 return {kind:terminal&&!truncated&&!malformed?'classified':'incomplete',truncated,
  records:logTexts.length,markers:classifyOrderLogs(text),evidence:orderRuntimeEvidence(text)};
}
export async function readOrderLogs(id,token,request=fetch){
 if(!/^cpv_[a-z0-9]+$/.test(id??'')||typeof token!=='string'||token.length<20)throw Error('order_log_input');
 let reader,status=0;
 try{
  const full=process.env.FBMN_ORDER_CAPTURE_LOG==='1'&&id===incidentVersion;
  const r=await request('https://api.prisma.io/v1/deployments/'+id+'/logs'+(full?'?from_start=true':''),{method:'GET',redirect:'error',signal:AbortSignal.timeout(12000),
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
  const result={status,...classifyOrderLogPage(raw,truncated)};
  try{if(captureOrderLog(id,raw,truncated))result.diagnosticCaptured=true;}
  catch{result.diagnosticCaptured=false;}
  return result;
 }catch{return {status,kind:'unavailable'};}
 finally{if(reader){await reader.cancel().catch(()=>{});reader.releaseLock();}}
}
