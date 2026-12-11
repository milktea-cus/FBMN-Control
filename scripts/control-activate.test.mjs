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
