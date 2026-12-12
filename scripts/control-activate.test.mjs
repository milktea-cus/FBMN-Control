import {test} from 'node:test';
import assert from 'node:assert/strict';
import {configurationDigest} from './platform-runtime-proof.mjs';
import {verifyActivation,resolverOrigin} from './control-activation-boot.mjs';
import {readReceipt,validateHistory,verifyRoleReceipt} from './control-activate.mjs';
const source='a'.repeat(40),key=Buffer.alloc(32,7).toString('base64url'),salt='b'.repeat(64);
const digest=configurationDigest('fbmn-resolver',{FBMN_RESOLVER_LOOKUP_KEY:key},salt);
test('recovery and business require exact resolver origin and durable key',()=>{
 const p={mode:'business',sourceSha:source,salt,digest},env={FBMN_LINK_ORIGIN:resolverOrigin,FBMN_RESOLVER_LOOKUP_KEY:key};
 assert.equal(verifyActivation(p,env),'business');
 assert.equal(verifyActivation({...p,mode:'recovery'},env),'recovery');
 assert.throws(()=>verifyActivation(p,{...env,FBMN_LINK_ORIGIN:'https://other.example.com'}));
 assert.throws(()=>verifyActivation(p,{...env,FBMN_RESOLVER_LOOKUP_KEY:Buffer.alloc(32,8).toString('base64url')}));
});
test('retry only retained candidate ids for exact source',()=>{
 const old='cpv_d9o0o11tlks8v4a7af5eb1re',r=readReceipt({sourceSha:source,recovery:'cpv_recovery',business:null},source);
 assert.deepEqual(readReceipt(null,source),{sourceSha:source,recovery:null,business:null});
 assert.throws(()=>readReceipt(r,'c'.repeat(40)));
 assert.throws(()=>readReceipt({...r,business:r.recovery},source));
 assert.doesNotThrow(()=>validateHistory([{id:old,status:'live'},{id:r.recovery,status:'ready'}],old,r));
 assert.throws(()=>validateHistory([{id:old,status:'live'},{id:'cpv_unknown',status:'ready'}],old,r));
});

test('only exact retired auth predecessor is eligible before first activation',()=>{
 const old='cpv_d9o0o11tlks8v4a7af5eb1re',retired='cpv_rc8nfhdo25hdd7e4dgab0ghz',serviceId='cps_rzkrr02qigc09kqiezhjf5lz';
 const r=readReceipt(null,source),history=[{id:old,serviceId,status:'live'},{id:retired,serviceId,status:'ready'}];
 assert.deepEqual(validateHistory(history,old,r,true),[retired]);
 assert.throws(()=>validateHistory(history,old,r));
 assert.throws(()=>validateHistory([...history,{id:'cpv_unknown',serviceId,status:'ready'}],old,r,true));
 assert.throws(()=>validateHistory(history,retired,r,true));
 assert.throws(()=>validateHistory(history,old,{...r,recovery:'cpv_recovery'},true));
 assert.throws(()=>validateHistory([{...history[0],serviceId:'cps_foreign'},history[1]],old,r,true));
 assert.throws(()=>validateHistory([history[0],history[0]],old,r,true));
 assert.deepEqual(validateHistory([history[0],{...history[1],status:'stopped'}],old,r),[]);
});

import {relayOrigin,parseProbeOutput,verifyRelayReadiness} from './control-relay-readiness.mjs';
const reply=(body,status=200,contentType='application/json; charset=utf-8')=>new Response(body,{status,headers:{'Content-Type':contentType}});
test('Relay readiness retries transport and provider failures, checks exact public URL and never sends credentials',async()=>{
 let count=0,waits=0;
 const r=await verifyRelayReadiness({request:async(url,opts)=>{
  assert.equal(url,relayOrigin+'/readyz');assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');
  assert.equal(opts.cache,'no-store');assert.deepEqual(opts.headers,{Accept:'application/json'});
  if(++count===1)throw Error('transport detail not for logs');
  if(count===2)return reply('{"error":"unavailable"}',503);
  if(count===3)return reply('{"status":"ready"}',200,'text/html');
  if(count===4)return reply('not JSON');
  if(count===5)return reply('{"status":"paused"}');
  return reply('{"status":"ready"}',200,'Application/JSON; charset=utf-8');
 },sleep:async ms=>{assert.equal(ms,2000);waits++;}});
 assert.deepEqual(r,{attempts:6,status:200,kind:'ready'});assert.equal(waits,5);
 assert.deepEqual(parseProbeOutput(JSON.stringify(r)),r);
});
test('Relay readiness fails closed on bounded retries, false health, oversize body and malformed helper output',async()=>{
 for(const [response,kind,status] of [
  [()=>reply('{"status":"ready"}',503),'http',503],
  [()=>reply('{"ok":true}'),'not_ready',200],
  [()=>reply('x'.repeat(4097)),'body_size',200],
  [()=>reply('{"status":"not_ready"}'),'not_ready',200],
  [()=>reply('{}',403),'http',403]
 ]){
  let attempts=0;
  const r=await verifyRelayReadiness({request:async()=>{attempts++;return response();},sleep:async()=>{}});
  assert.equal(attempts,6);assert.deepEqual(r,{attempts:6,status,kind});
 }
 assert.equal(parseProbeOutput('{"attempts":1,"status":503,"kind":"ready"}'),null);
 assert.equal(parseProbeOutput('{"attempts":1,"status":200,"kind":"ready","secret":"x"}'),null);
 assert.equal(parseProbeOutput('not JSON'),null);
});
