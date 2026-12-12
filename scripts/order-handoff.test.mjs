import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {generateKeyPairSync} from 'node:crypto';
import {readReceipt,validateHistory,desiredVariables} from './order-handoff.mjs';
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
});
