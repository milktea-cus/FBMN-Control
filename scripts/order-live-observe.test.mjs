// Incident-only public HTTP observations. Never merge this temporary probe.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
const origin='https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build';
const proof={status:'ready',instance:'fbmn-order',sourceSha:'4a872a98361cb3145450780aad4cf690b0de18f6',schemaSha256:'33ee840fd3b00a0f568d51b8921e4161d11969c0fdb630295eb560bacdc477fd',businessEnabled:false};
function classify(status,body){
 const value=body&&typeof body==='object'?body:{};
 let exactCommissioning=false;
 try{assert.deepEqual(value,proof);exactCommissioning=true;}catch{}
 return {status,applicationStatus:['ok','ready','not_ready'].includes(value.status)?value.status:null,exactCommissioning};
}
test('incident observer never emits arbitrary response values',()=>{
 assert.deepEqual(classify(503,{status:'PRIVATE',error:'PRIVATE',token:'PRIVATE'}),{status:503,applicationStatus:null,exactCommissioning:false});
 assert.equal(classify(200,proof).exactCommissioning,true);
 assert.equal(classify(200,{...proof,sourceSha:'a'.repeat(40)}).exactCommissioning,false);
});
async function observe(path){
 let reader,status=0;
 const started=Date.now();
 try{
  const response=await fetch(origin+path,{method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Accept:'application/json'}});
  status=response.status;reader=response.body?.getReader();
  if(!reader)return {...classify(status,null),kind:'empty',slow:Date.now()-started>3000};
  const chunks=[];let size=0;
  for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>4096)return {...classify(status,null),kind:'oversize',slow:Date.now()-started>3000};chunks.push(value);}
  let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return {...classify(status,null),kind:'non_json',slow:Date.now()-started>3000};}
  return {...classify(status,body),kind:'json',slow:Date.now()-started>3000};
 }catch{return {...classify(status,null),kind:'unavailable',slow:Date.now()-started>3000};}
 finally{if(reader){await reader.cancel().catch(()=>{});reader.releaseLock();}}
}
const enabled=process.env.GITHUB_ACTIONS==='true'&&process.env.GITHUB_EVENT_NAME==='pull_request'&&process.env.GITHUB_REPOSITORY==='milktea-cus/FBMN-Control'&&process.env.GITHUB_HEAD_REF==='diagnose/order-live-readiness-48951876108';
test('TEMPORARY OBSERVATION ONLY: public predecessor HTTP, no deploy or credentials',{skip:!enabled,timeout:120000},async()=>{
 for(let sample=1;sample<=3;sample++){
  const health=await observe('/healthz'),ready=await observe('/readyz'),commissioning=await observe('/api/v1/commissioning');
  console.log('FBMN_ORDER_LIVE_OBSERVATION '+JSON.stringify({sample,health,ready,commissioning}));
  if(sample<3)await sleep(5000);
 }
 // No health assertion: a test pass is NOT a production-readiness claim.
});
