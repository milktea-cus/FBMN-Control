import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyOrderReadiness,parseOrderProbeOutput,orderProbeTimeoutMs} from './order-handoff-probe.mjs';
import {classifyOrderLogs,classifyOrderLogPage,readOrderLogs} from './order-handoff-logs.mjs';
const p=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
const fixture='https://candidate.sin.prisma.build';
const reply=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json',...headers}});
const recovery={status:'ready',instance:'fbmn-order',sourceSha:p.sourceSha,schemaSha256:p.schema,businessEnabled:false};
test('isolated HTTP probe retries and verifies exact recovery receipt',async()=>{
 let n=0;
 const r=await verifyOrderReadiness({base:fixture,mode:'recovery'},{pause:async()=>{},request:async(url,opts)=>{
  assert.equal(opts.redirect,'error');assert.deepEqual(opts.headers,{Accept:'application/json'});
  if(++n===1)throw Error('private transport detail');
  return url.endsWith('/readyz')?reply({status:'ready'}):reply(recovery);
 }});
 assert.deepEqual(r,{attempts:2,stage:'complete',kind:'ready',status:200});
 assert.deepEqual(parseOrderProbeOutput(JSON.stringify(r)),r);
});
test('wrong source, missing readiness and unsafe domains remain blocked',async()=>{
 const args={base:fixture,mode:'recovery'};
 for(const [request,stage,kind,status] of [
  [async()=>reply({status:'not_ready'},503),'readiness','http',503],
  [async()=>reply({status:'ready'}),'commissioning','proof',200],
  [async()=>new Response('upstream failure',{status:502}),'readiness','http',502],
  [async()=>new Response('x'.repeat(4097),{headers:{'Content-Type':'application/json'}}),'readiness','body_size',200],
 ]){
  const r=await verifyOrderReadiness(args,{request,pause:async()=>{}});
  assert.deepEqual(r,{attempts:16,stage,kind,status});
 }
 await assert.rejects(()=>verifyOrderReadiness({...args,base:'https://evil.example'},{request:()=>{throw Error('unexpected');}}));
 assert.equal(parseOrderProbeOutput('{"attempts":1,"kind":"ready","stage":"complete","status":200,"raw":"secret"}'),null);
});
test('business check verifies exact source, edge and pause fence',async()=>{
 const key='a'.repeat(64),input={base:fixture,mode:'business',key};
 const request=async(url,opts)=>{
  if(url.endsWith('/readyz'))return reply({status:'ready'});
  if(url.endsWith('/healthz'))return reply({status:'ok'},200,{'X-Tando-Revision':p.sourceSha});
  if(url.endsWith('/api/v1/me'))return reply({error:'npp_paused'},503);
  if(!opts.headers['X-Tando-Push-Edge'])return reply({error:'forbidden'},403);
  assert.equal(opts.headers['X-Tando-Push-Edge'],key);assert.equal(opts.headers.Origin,p.pages);
  return reply({revision:p.sourceSha,webPush:'ready'});
 };
 assert.deepEqual(await verifyOrderReadiness(input,{request,pause:async()=>{}}),{attempts:1,stage:'complete',kind:'ready',status:200});
 const r=await verifyOrderReadiness(input,{pause:async()=>{},request:async(u,o)=>u.endsWith('/api/v1/me')?reply({},200):request(u,o)});
 assert.deepEqual(r,{attempts:16,stage:'paused',kind:'http',status:200});
});
test('provider log inspection emits only fixed flags, with exact route and bounded response',async()=>{
 const token='private-token-never-print-12345678';
 const x=await readOrderLogs('cpv_fixture',token,async(url,o)=>{
  assert.equal(url,'https://api.prisma.io/v1/deployments/cpv_fixture/logs');assert.equal(o.redirect,'error');
  assert.equal(o.headers.Authorization,'Bearer '+token);
  return new Response('{"type":"log","message":"FBMN_ORDER_CONFIGURATION_REFUSED '+token+'"}\n{"type":"terminal","kind":"end"}\n');
 });
 assert.equal(x.kind,'classified');assert.equal(x.records,1);assert.equal(x.markers.configRefused,true);assert.equal(x.markers.runtimeRefused,false);
 assert.ok(!JSON.stringify(x).includes(token));
 assert.equal(classifyOrderLogs('FBMN_ORDER_RECOVERY_READY').recoveryReady,true);
 assert.deepEqual(await readOrderLogs('cpv_fixture',token,async()=>new Response(token,{status:403})),{status:403,kind:'http'});
 const big=await readOrderLogs('cpv_fixture',token,async()=>new Response('x'.repeat(300000)));
 assert.equal(big.truncated,true);
 await assert.rejects(()=>readOrderLogs('../unsafe',token));
});

test('caller deadline covers the full worst-case retry budget for each mode',()=>{
 assert.equal(orderProbeTimeoutMs('old'),301000);
 assert.equal(orderProbeTimeoutMs('recovery'),301000);
 assert.equal(orderProbeTimeoutMs('business'),685000);
 assert.throws(()=>orderProbeTimeoutMs('unknown'));
});
test('terminal provider errors and incomplete pages never report a successful log read',async()=>{
 const token='private-token-never-print-12345678';
 const terminal=JSON.stringify({type:'terminal',kind:'error',message:token});
 const log=JSON.stringify({type:'log',message:'FBMN_ORDER_CONFIGURATION_REFUSED'});
 assert.deepEqual(await readOrderLogs('cpv_fixture',token,async()=>new Response(log+'\n'+terminal+'\n')),
  {status:200,kind:'provider_error',truncated:false});
 const incomplete=classifyOrderLogPage(log+'\n',false);
 assert.equal(incomplete.kind,'incomplete');assert.equal(incomplete.markers.configRefused,true);
 assert.equal(classifyOrderLogPage(log+'\n{"type":"terminal"',true).kind,'incomplete');
 assert.equal(classifyOrderLogPage(log+'\n{"type":"terminal","kind":"end"}\n',false).kind,'classified');
});
