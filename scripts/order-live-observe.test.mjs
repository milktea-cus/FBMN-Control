// Incident-only public HTTP observations. Never merge this temporary probe.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
const origin='https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build';
const proof={status:'ready',instance:'fbmn-order',sourceSha:'4a872a98361cb3145450780aad4cf690b0de18f6',schemaSha256:'33ee840fd3b00a0f568d51b8921e4161d11969c0fdb630295eb560bacdc477fd',businessEnabled:false};
const vocabulary=new Set(('error service application deployment project workspace server unavailable available temporarily permanently currently stopped stopping suspended paused disabled enabled active inactive running starting failed failure start boot bind port request requests limit limits exceeded quota usage billing payment plan upgrade free credits credit exhausted insufficient capacity resources memory cpu timeout gateway upstream connection refused reset healthy unhealthy backend not found no could cannot unable please try again later contact support prisma cloudflare nginx envoy maintenance overloaded forbidden denied access unexpected internal retry bad gateway region configuration required invalid missing terminated').split(' '));
function classify(status,body){
 const value=body&&typeof body==='object'?body:{};
 let exactCommissioning=false;
 try{assert.deepEqual(value,proof);exactCommissioning=true;}catch{}
 return {status,applicationStatus:['ok','ready','not_ready'].includes(value.status)?value.status:null,exactCommissioning};
}
function pageEvidence(raw,headers){
 const type=(headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
 const server=(headers.get('server')??'').toLowerCase();
 const visible=raw.slice(0,65536).replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,' ').replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi,' ').replace(/<[^>]*>/g,' ');
 const terms=[];
 for(const token of visible.split(/\s+/)){
  if(token.length>128||/[@/\\]/.test(token)||/\.[a-z0-9-]/i.test(token))continue;
  for(const match of token.matchAll(/[a-z]+/gi)){
   const word=match[0].toLowerCase();
   if(vocabulary.has(word))terms.push(word);
   if(terms.length===64)break;
  }
  if(terms.length===64)break;
 }
 return {contentType:['text/html','application/json','text/plain'].includes(type)?type:'other',server:['cloudflare','nginx','envoy','caddy','prisma'].includes(server)?server:'other',html:/<!doctype\s+html|<html\b/i.test(raw),terms};
}
test('incident observer emits fixed categories and words, never response values',()=>{
 assert.deepEqual(classify(503,{status:'PRIVATE',error:'PRIVATE',token:'PRIVATE'}),{status:503,applicationStatus:null,exactCommissioning:false});
 assert.equal(classify(200,proof).exactCommissioning,true);
 assert.equal(classify(200,{...proof,sourceSha:'a'.repeat(40)}).exactCommissioning,false);
 const headers=new Headers({'content-type':'text/html; charset=utf-8',server:'PRIVATE_SENTINEL'});
 const result=pageEvidence('<!doctype html><html><style>.failed { color:red }</style><script>billing</script><h1>Service unavailable</h1><p>Deployment stopped. PRIVATE_SENTINEL https://error.invalid user@failed.invalid /private/port</p></html>',headers);
 assert.deepEqual(result,{contentType:'text/html',server:'other',html:true,terms:['service','unavailable','deployment','stopped']});
 assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
 assert.equal(pageEvidence('failed '.repeat(100),headers).terms.length,64);
});
async function observe(path){
 let reader,status=0,headers=new Headers();
 const started=Date.now();
 const finish=(kind,raw='',body=null,truncated=false)=>({...classify(status,body),kind,slow:Date.now()-started>3000,truncated,...pageEvidence(raw,headers)});
 try{
  const response=await fetch(origin+path,{method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Accept:'application/json'}});
  status=response.status;headers=response.headers;reader=response.body?.getReader();
  if(!reader)return finish('empty');
  const chunks=[];let size=0,truncated=false;
  for(;;){const {value,done}=await reader.read();if(done)break;const remain=65536-size;chunks.push(value.subarray(0,remain));size+=Math.min(value.byteLength,remain);if(value.byteLength>=remain){truncated=true;break;}}
  const raw=Buffer.concat(chunks).toString('utf8');
  let body;try{body=JSON.parse(raw);}catch{return finish('non_json',raw,null,truncated);}
  return finish('json',raw,body,truncated);
 }catch{return finish('unavailable');}
 finally{if(reader){await reader.cancel().catch(()=>{});reader.releaseLock();}}
}
const enabled=process.env.GITHUB_ACTIONS==='true'&&process.env.GITHUB_EVENT_NAME==='pull_request'&&process.env.GITHUB_REPOSITORY==='milktea-cus/FBMN-Control'&&process.env.GITHUB_HEAD_REF==='diagnose/order-live-readiness-48951876108';
test('TEMPORARY OBSERVATION ONLY: classify public HTTP error page without publishing it',{skip:!enabled,timeout:60000},async()=>{
 for(let sample=1;sample<=2;sample++){
  console.log('FBMN_ORDER_ERROR_PAGE '+JSON.stringify({sample,health:await observe('/healthz'),ready:await observe('/readyz')}));
  if(sample<2)await sleep(5000);
 }
 // A test pass is NOT a readiness claim. No production mutation is performed.
});
