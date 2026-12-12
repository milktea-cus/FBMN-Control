import {test} from 'node:test';
import assert from 'node:assert/strict';
import {previousReceipt,resumeContext,validateResumeSnapshot,resumeCommissioning} from './order-commissioning-resume.mjs';
const p={sourceSha:'70d8402e09cd99091087e6cb14c18b15d4be6f9f',oldId:'cpv_clwfyj20fqn0koq039h5qpvs',serviceId:'cps_mzp3zeom4lzm4lze5j4c71y3',projectId:'proj_ljz0slruw02mndemnp92loz2'};
const r={sourceSha:'e48f34c9836a901dba5198618b5044acd2387355',recovery:'cpv_z4rswcn4gdflevlun9co2mzt',business:null};
const snapshot=(status='stopped')=>({receipt:structuredClone(r),live:p.oldId,id:p.oldId,serviceId:p.serviceId,projectId:p.projectId,status,history:[{id:p.oldId,status},{id:r.recovery,status:'running'}]});
function harness(overrides={}){
 const calls=[];let reads=0;
 const deps={inspect:async()=>{calls.push('inspect');return snapshot(++reads<3?'stopped':'running');},recheck:async()=>{calls.push('ci');},start:async id=>{assert.equal(id,p.oldId);calls.push('start');},pause:async()=>{calls.push('pause');},report:status=>{calls.push('report:'+status);},...overrides};
 return {calls,deps};
}
test('commissioning resume is limited to exact old source, receipt, service and target',()=>{
 assert.equal(previousReceipt(p,r),true);
 for(const change of [{sourceSha:p.sourceSha},{recovery:'cpv_other'},{business:'cpv_business'},{extra:true}])assert.ok(!previousReceipt(p,{...r,...change}));
 for(const change of [{sourceSha:'a'.repeat(40)},{oldId:'cpv_other'},{serviceId:'cps_other'},{projectId:'proj_other'}])assert.ok(!previousReceipt({...p,...change},r));
 assert.ok(!previousReceipt(p,null));
});
test('only canonical fresh protected main prepare may request commissioning resume',()=>{
 const env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',GITHUB_REPOSITORY_OWNER_ID:'301684921',GITHUB_ACTOR_ID:'301684921',GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'issue_comment',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40)};
 const event={comment:{body:'/prepare fbmn order '+env.GITHUB_SHA},issue:{number:1,state:'closed',pull_request:{url:'https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1'}}};
 const auth={operation:'order-handoff',instance:'fbmn-control',sourceSha:env.GITHUB_SHA,productionAuthorized:false},proof={orderSha:p.sourceSha,controlSha:env.GITHUB_SHA};
 assert.equal(resumeContext(env,event,auth,proof,p),true);
 for(const key of Object.keys(env))assert.equal(resumeContext({...env,[key]:'invalid'},event,auth,proof,p),false);
 assert.equal(resumeContext(env,{...event,comment:{body:'/activate fbmn order '+env.GITHUB_SHA}},auth,proof,p),false);
 assert.equal(resumeContext(env,{...event,issue:{...event.issue,state:'open'}},auth,proof,p),false);
 assert.equal(resumeContext(env,event,{...auth,productionAuthorized:true},proof,p),false);
 assert.equal(resumeContext(env,event,auth,{...proof,orderSha:r.sourceSha},p),false);
});
test('verified stopped predecessor is started once then must read back running',async()=>{
 const {deps,calls}=harness();
 assert.deepEqual(await resumeCommissioning(p,r,deps),{started:true,status:'running'});
 assert.deepEqual(calls,['inspect','report:stopped','ci','inspect','start','inspect']);
});
test('a non-stopped predecessor is never restarted or mutated',async()=>{
 for(const status of ['running','starting','failed','unknown-private-status']){
  const {deps,calls}=harness({inspect:async()=>snapshot(status)});
  const result=await resumeCommissioning(p,r,deps);
  assert.equal(result.started,false);assert.ok(!calls.includes('start'));assert.ok(!calls.includes('ci'));
  assert.ok(!JSON.stringify(result).includes('private'));
 }
});
test('changed ownership, live version, receipt or active history refuses before mutation',async()=>{
 const variants=[s=>({...s,live:r.recovery}),s=>({...s,id:r.recovery}),s=>({...s,serviceId:'cps_other'}),s=>({...s,projectId:'proj_other'}),s=>({...s,receipt:{...r,business:'cpv_business'}}),s=>({...s,history:[...s.history,{id:'cpv_unknown',status:'running'}]}),s=>({...s,history:[...s.history,s.history[0]]}),s=>({...s,history:[{id:p.oldId,status:'running'},s.history[1]]}),s=>({...s,history:s.history.slice(0,1)})];
 for(const change of variants){
  let started=0;
  const {deps}=harness({inspect:async()=>change(snapshot()),start:async()=>{started++;}});
  await assert.rejects(()=>resumeCommissioning(p,r,deps));assert.equal(started,0);
 }
});
test('main or state change before POST blocks the start',async()=>{
 const failure=harness({recheck:async()=>{throw Error('main_advanced');}});
 await assert.rejects(()=>resumeCommissioning(p,r,failure.deps),/main_advanced/);assert.ok(!failure.calls.includes('start'));
 let read=0;const changed=harness({inspect:async()=>snapshot(++read===1?'stopped':'running')});
 await assert.rejects(()=>resumeCommissioning(p,r,changed.deps),/order_resume_state_changed/);assert.ok(!changed.calls.includes('start'));
});
test('ambiguous start failure and bounded readback never repeat a POST',async()=>{
 let starts=0;const failure=harness({start:async()=>{starts++;throw Error('order_resume_start_unknown');}});
 await assert.rejects(()=>resumeCommissioning(p,r,failure.deps),/order_resume_start_unknown/);assert.equal(starts,1);
 const stuck=harness({inspect:async()=>snapshot()});
 await assert.rejects(()=>resumeCommissioning(p,r,stuck.deps),/order_resume_not_running/);
 assert.equal(stuck.calls.filter(x=>x==='start').length,1);assert.equal(stuck.calls.filter(x=>x==='pause').length,9);
});
test('identity or receipt drift after start aborts without further mutation',async()=>{
 let read=0;const {deps,calls}=harness({inspect:async()=>++read<3?snapshot():({...snapshot('running'),live:'cpv_unknown'})});
 await assert.rejects(()=>resumeCommissioning(p,r,deps),/order_resume_identity/);
 assert.equal(calls.filter(x=>x==='start').length,1);
 assert.doesNotThrow(()=>validateResumeSnapshot(p,r,{...snapshot(),history:[...snapshot().history,{id:'cpv_retired',status:'stopped'}]}));
});
