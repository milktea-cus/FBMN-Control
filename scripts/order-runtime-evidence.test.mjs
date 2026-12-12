import {test} from 'node:test';
import assert from 'node:assert/strict';
import {classifyOrderLogPage,orderRuntimeEvidence} from './order-handoff-logs.mjs';
const encode=(text,kind='end')=>JSON.stringify({type:'log',text,byteStart:0,byteEnd:42})+'\n'+JSON.stringify({type:'terminal',kind,code:'END',message:'provider-private-message',retryable:false,cursor:null})+'\n';
test('pinned log.text yields fixed exception/exit/source evidence, never arbitrary stack text',()=>{
 const sentinel='PRIVATE_TOKEN_1234 owner@example.invalid libsql://private.turso.io';
 const page=classifyOrderLogPage(encode('TypeError: '+sentinel+'\n at /bundle/order-runtime-boot.mjs:81:17\n at /tmp/private-user.js:99:22\nProcess exited with code 1\nFBMN_ORDER_CONFIGURATION_VERIFIED'),false);
 assert.equal(page.kind,'classified');assert.equal(page.records,1);
 assert.equal(page.markers.configVerified,true);
 const normalized=classifyOrderLogPage(encode('FBMN_ORDER_LAUNCH_PORT_NORMALIZED\nFBMN_ORDER_LAUNCH_NEON_NORMALIZED'),false);
 assert.equal(normalized.markers.launchPortNormalized,true);assert.equal(normalized.markers.launchNeonNormalized,true);
 assert.equal(normalized.markers.recoveryReady,false);
 assert.deepEqual(page.evidence.exceptions,['TypeError']);
 assert.deepEqual(page.evidence.exitCodes,[1]);
 assert.deepEqual(page.evidence.frames,[{file:'order-runtime-boot.mjs',line:81,column:17}]);
 const output=JSON.stringify(page);
 for(const value of ['PRIVATE_TOKEN_1234','owner@example.invalid','private.turso.io','private-user','provider-private-message','/bundle/'])assert.ok(!output.includes(value));
});
test('native failures and incomplete logs cannot be mistaken for application readiness',()=>{
 const page=classifyOrderLogPage(encode('SIGKILL out of memory allocation failed'),false);
 assert.equal(page.markers.recoveryReady,false);
 assert.deepEqual(page.evidence.signals,['SIGKILL']);assert.equal(page.evidence.flags.outOfMemory,true);
 assert.deepEqual(classifyOrderLogPage(encode('secret','error'),false),{kind:'provider_error',truncated:false});
 assert.equal(classifyOrderLogPage(encode('hello','unknown'),false).kind,'incomplete');
 assert.equal(classifyOrderLogPage('{"type":"log","text":"not ready"}\n',false).kind,'incomplete');
});
test('diagnostic output cardinality stays bounded with repeated or hostile log lines',()=>{
 const text=Array.from({length:100},(_,i)=>' at /secret/db.js:'+i+':1\nProcess exited with code '+i).join('\n');
 const evidence=orderRuntimeEvidence(text);
 assert.equal(evidence.frames.length,16);assert.equal(evidence.exitCodes.length,8);
 assert.ok(!JSON.stringify(evidence).includes('/secret/'));
});
