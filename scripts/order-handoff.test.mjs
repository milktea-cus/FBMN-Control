import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {generateKeyPairSync} from 'node:crypto';
import {readReceipt,validateHistory,desiredVariables,verifyHandoffPhase,mayReplaceFailedRecovery,failedRecoveryId,failedRecoveryProbe} from './order-handoff.mjs';
import {makeHandoffProof,verifyHandoffProof,resolveOrderLaunchInputs,orderHttpPort} from './order-handoff-boot.mjs';
const p=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
test('only exact independently retained Order versions may be promoted or retired',()=>{
 const r=readReceipt(null);
 assert.equal(r.sourceSha,p.sourceSha);
 assert.throws(()=>readReceipt({...r,sourceSha:'a'.repeat(40)}));
 assert.throws(()=>readReceipt({...r,business:'cpv_unknown'}));
 assert.throws(()=>readReceipt({...r,recovery:p.oldId}));
 const history=[{id:p.oldId,serviceId:p.serviceId,status:'live'}];
 assert.doesNotThrow(()=>validateHistory(history,p.oldId,r));
 assert.throws(()=>validateHistory([...history,{id:'cpv_unknown',status:'ready'}],p.oldId,r));
 assert.throws(()=>validateHistory([{...history[0],serviceId:'cps_foreign'}],p.oldId,r));
 const known=readReceipt({...r,recovery:'cpv_recovery'});
 assert.doesNotThrow(()=>validateHistory([...history,{id:known.recovery,status:'ready'}],p.oldId,known));
});
test('runtime variables use only Order pins and independently durable credentials',()=>{
 const key=Buffer.alloc(32,1).toString('base64url'),relay=Buffer.alloc(32,2).toString('base64url');
 const keys={FBMN_ORDER_CONTROL_WRAP_KEY:key,FBMN_ORDER_WEB_PUSH_EDGE_KEY:'c'.repeat(64),
  FBMN_ORDER_WEB_PUSH_VAPID_JWK:JSON.stringify(generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'jwk'}))};
 const v=desiredVariables(keys,relay);
 assert.equal(v.FBMN_EXPECTED_TURSO_URL,p.database);assert.equal(v.FBMN_CONTROL_ORIGIN,p.control);
 assert.equal(v.FBMN_CUSTOMER_RELAY_ORIGIN,p.relay);assert.equal(v.FBMN_CUSTOMER_RELAY_TOKEN,relay);
 assert.equal(v.FBMN_CONTROL_WRAP_KEY,key);assert.equal(v.FBMN_WEB_PUSH_EDGE_KEY,keys.FBMN_ORDER_WEB_PUSH_EDGE_KEY);
 assert.equal(v.FBMN_PRODUCTION_ENABLED,'true');
 for(const k of ['DATABASE_URL','TURSO_AUTH_TOKEN','FBMN_CONTROL_ENROLLMENT_SECRET','FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT'])assert.ok(!Object.hasOwn(v,k));
 assert.throws(()=>desiredVariables({...keys,FBMN_ORDER_CONTROL_WRAP_KEY:'bad'},relay));
 assert.throws(()=>desiredVariables(keys,'bad'));
 assert.throws(()=>desiredVariables(keys,key));
 const plan={instance:'fbmn-order',sourceSha:p.sourceSha};
 const proof=makeHandoffProof('business',p.sourceSha,v);
 assert.equal(verifyHandoffProof(proof,plan,v),'business');
 assert.throws(()=>verifyHandoffProof({...proof,mode:'recovery'},plan,v));
 assert.throws(()=>verifyHandoffProof(proof,{...plan,sourceSha:'a'.repeat(40)},v));
 for(const k of Object.keys(v))assert.throws(()=>verifyHandoffProof(proof,plan,{...v,[k]:'changed'}));
 assert.ok(!JSON.stringify(proof).includes(key));
 const profile={schemaVersion:1,instanceId:plan.instance,controlOrigin:p.control,
  inventory:{neonAuthUrl:p.neon,tursoUrl:p.database,pagesOrigin:p.pages,imageOrigin:p.image}};
 const original={...v,PORT:'3000',NEON_AUTH_BASE_URL:'https://old.invalid/auth',
  DATABASE_URL:p.database,TURSO_AUTH_TOKEN:'fixture-not-a-real-token',FBMN_BUILD_SHA:plan.sourceSha};
 for(const mode of ['recovery','business']){
  const proof=makeHandoffProof(mode,plan.sourceSha,v);
  const resolved=resolveOrderLaunchInputs(proof,plan,profile,original);
  assert.deepEqual(resolved,{mode,port:String(orderHttpPort),neon:p.neon,portNormalized:true,neonNormalized:true});
  assert.equal(original.PORT,'3000');assert.equal(original.NEON_AUTH_BASE_URL,'https://old.invalid/auth');
  const exact=resolveOrderLaunchInputs(proof,plan,profile,{...v,PORT:'8080',NEON_AUTH_BASE_URL:p.neon});
  assert.equal(exact.portNormalized,false);assert.equal(exact.neonNormalized,false);
  for(const k of ['neonAuthUrl','tursoUrl','pagesOrigin','imageOrigin'])
   assert.throws(()=>resolveOrderLaunchInputs(proof,plan,{...profile,inventory:{...profile.inventory,[k]:'https://wrong.invalid'}},original));
  assert.throws(()=>resolveOrderLaunchInputs(proof,plan,profile,{...original,FBMN_EXPECTED_NEON_AUTH_URL:'https://wrong.invalid/auth'}));
  assert.throws(()=>resolveOrderLaunchInputs(proof,plan,{...profile,controlOrigin:'https://wrong.invalid'},original));
 }
});

test('early enrollment variable does not block read-only preparation or authorize activation',()=>{
 const old=readReceipt(null), supplied=new Set(['FBMN_CONTROL_ENROLLMENT_SECRET']);
 assert.doesNotThrow(()=>verifyHandoffPhase('prepare',old,p.oldId,supplied));
 assert.throws(()=>verifyHandoffPhase('activate',old,p.oldId,supplied));
 const ready=readReceipt({...old,recovery:'cpv_recovery'});
 assert.doesNotThrow(()=>verifyHandoffPhase('prepare',ready,ready.recovery,supplied));
 assert.throws(()=>verifyHandoffPhase('activate',ready,ready.recovery,new Set()));
 assert.doesNotThrow(()=>verifyHandoffPhase('activate',ready,ready.recovery,supplied));
 const live=readReceipt({...ready,business:'cpv_business'});
 assert.throws(()=>verifyHandoffPhase('prepare',live,live.business,supplied));
});

test('only the independently observed broken non-live recovery can be replaced',()=>{
 const r=readReceipt({sourceSha:p.sourceSha,recovery:failedRecoveryId,business:null});
 assert.equal(mayReplaceFailedRecovery('prepare',r,p.oldId),true);
 assert.equal(mayReplaceFailedRecovery('prepare',r,failedRecoveryId),false);
 assert.equal(mayReplaceFailedRecovery('activate',r,p.oldId),false);
 assert.equal(mayReplaceFailedRecovery('prepare',{...r,recovery:'cpv_other'},p.oldId),false);
 assert.equal(mayReplaceFailedRecovery('prepare',{...r,sourceSha:'a'.repeat(40)},p.oldId),false);
 assert.equal(mayReplaceFailedRecovery('prepare',{...r,recovery:'cpv_hxsr3kuxx25hiwd20lpg28n6'},p.oldId),false);
 const failed={stage:'readiness',kind:'http',status:502,attempts:16,readiness502s:16};
 assert.equal(failedRecoveryProbe(failed),true);
 for(const x of [null,{...failed,status:503},{...failed,attempts:1},{...failed,kind:'transport'},{...failed,stage:'commissioning'},{...failed,readiness502s:15},{...failed,readiness502s:undefined}])
  assert.equal(failedRecoveryProbe(x),false);
 assert.equal(mayReplaceFailedRecovery('prepare',{...r,business:'cpv_business'},p.oldId),false);
});
