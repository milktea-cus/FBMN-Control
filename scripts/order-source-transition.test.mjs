import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readReceipt,isPreviousOrderReceipt,transitionOrderSource,verifyHandoffPhase,previousOrderSource,previousOrderRecovery} from './order-handoff.mjs';
const p=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
const old={sourceSha:previousOrderSource,recovery:previousOrderRecovery,business:null};
function fixture(status='running'){
 const calls=[],state={live:p.oldId,receipt:{...old},deployment:{id:previousOrderRecovery,serviceId:p.serviceId,status}};
 const deps={
  inspect:async()=>{calls.push('inspect');return structuredClone(state);},
  probeFailed:async()=>{calls.push('probe');return {attempts:16,readiness502s:16,stage:'readiness',kind:'http',status:502};},
  stop:async id=>{assert.equal(id,previousOrderRecovery);calls.push('stop');state.deployment.status='stopped';},
  save:async next=>{calls.push('save');assert.equal(state.deployment.status,'stopped');state.receipt=structuredClone(next);}
 };
 return {calls,state,deps};
}
test('only the exact reviewed old receipt is admitted for preparation, never activation',()=>{
 assert.equal(isPreviousOrderReceipt(old),true);
 assert.throws(()=>readReceipt(old));
 assert.deepEqual(readReceipt(old,true),old);
 for(const r of [{...old,sourceSha:'a'.repeat(40)},{...old,recovery:'cpv_other'},
  {...old,business:'cpv_business'},{...old,extra:1}]){
  assert.equal(isPreviousOrderReceipt(r),false);assert.throws(()=>readReceipt(r,true));
 }
 assert.doesNotThrow(()=>verifyHandoffPhase('prepare',old,p.oldId,new Set()));
 assert.throws(()=>verifyHandoffPhase('prepare',old,previousOrderRecovery,new Set()));
 assert.throws(()=>verifyHandoffPhase('activate',old,previousOrderRecovery,new Set(['FBMN_CONTROL_ENROLLMENT_SECRET'])));
});
test('transition rechecks exact ownership/live/receipt, stops before saving, then uses new source',async()=>{
 const f=fixture();
 const next=await transitionOrderSource('prepare',old,f.deps);
 assert.deepEqual(next,{sourceSha:p.sourceSha,recovery:null,business:null});
 assert.deepEqual(f.state.receipt,next);
 assert.deepEqual(f.calls,['inspect','probe','inspect','stop','inspect','save']);
 assert.equal(isPreviousOrderReceipt(next),false);
 await assert.rejects(()=>transitionOrderSource('prepare',next,f.deps));
});
test('healthy, proof-mismatched, transport and non-502 probes cannot authorize retirement',async()=>{
 for(const result of [null,{attempts:1,stage:'complete',kind:'ready',status:200},
  {attempts:16,stage:'commissioning',kind:'proof',status:200},
  {attempts:16,stage:'readiness',kind:'transport',status:0},
  {attempts:16,stage:'readiness',kind:'http',status:503},
  {attempts:16,readiness502s:15,stage:'readiness',kind:'http',status:502}]){
  const f=fixture();f.deps.probeFailed=async()=>result;
  await assert.rejects(()=>transitionOrderSource('prepare',old,f.deps),/order_prior_readiness_changed/);
  assert.ok(!f.calls.includes('stop'));assert.ok(!f.calls.includes('save'));
 }
});
test('foreign, live, changed receipt and failed policy checks refuse before mutation',async()=>{
 for(const alter of [s=>{s.live=previousOrderRecovery;},s=>{s.deployment.serviceId='cps_other';},
  s=>{s.deployment.id='cpv_other';},s=>{s.receipt.business='cpv_business';}]){
  const f=fixture();alter(f.state);
  await assert.rejects(()=>transitionOrderSource('prepare',old,f.deps));
  assert.ok(!f.calls.includes('stop'));assert.ok(!f.calls.includes('save'));
 }
 const f=fixture();let reads=0;
 const original=f.deps.inspect;
 f.deps.inspect=async()=>{if(++reads===2)throw Error('main_advanced');return original();};
 await assert.rejects(()=>transitionOrderSource('prepare',old,f.deps),/main_advanced/);
 assert.ok(!f.calls.includes('stop'));assert.ok(!f.calls.includes('save'));
 const g=fixture();await assert.rejects(()=>transitionOrderSource('activate',old,g.deps));assert.deepEqual(g.calls,[]);
});
test('interrupted stop/save resumes without stopping another candidate or forgetting an active one',async()=>{
 const f=fixture();f.deps.stop=async()=>{f.calls.push('stop');};
 await assert.rejects(()=>transitionOrderSource('prepare',old,f.deps),/order_prior_stop_unverified/);
 assert.ok(!f.calls.includes('save'));
 const g=fixture();const save=g.deps.save;
 g.deps.save=async()=>{throw Error('receipt_unavailable');};
 await assert.rejects(()=>transitionOrderSource('prepare',old,g.deps),/receipt_unavailable/);
 assert.equal(g.state.deployment.status,'stopped');assert.deepEqual(g.state.receipt,old);
 g.calls.length=0;g.deps.save=save;
 await transitionOrderSource('prepare',old,g.deps);
 assert.deepEqual(g.calls,['inspect','inspect','inspect','save']);
 assert.deepEqual(g.state.receipt,{sourceSha:p.sourceSha,recovery:null,business:null});
});
