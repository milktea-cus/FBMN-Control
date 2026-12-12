import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {orderFailureVocabulary,classifyOrderLogPage,readOrderLogs} from './order-handoff-logs.mjs';
test('generic failures retain fixed words/codes only, never log values or messages',()=>{
 const privateText='PRIVATE_SENTINEL_123 user@example.invalid libsql://private.invalid /secret/private-file.js';
 const result=orderFailureVocabulary('\x1b[31merror: Failed to start server. Is port 8080 already in use?\x1b[0m '+privateText+'\nError: EADDRINUSE '+privateText);
 assert.deepEqual(result,{codes:['EADDRINUSE'],terms:[['error','failed','to','start','server','port','already','in','use'],['error']]});
 const output=JSON.stringify(result);
 for(const value of ['PRIVATE_SENTINEL','user@','example.invalid','libsql://','private.invalid','/secret/','8080','private-file'])assert.ok(!output.includes(value));
});
test('unrecognized errors stay unrecognized and output cardinality is bounded',()=>{
 assert.deepEqual(orderFailureVocabulary('ordinary PRIVATE_SENTINEL'),{codes:[],terms:[]});
 assert.deepEqual(orderFailureVocabulary('error PRIVATE_SENTINEL'),{codes:[],terms:[['error']]});
 const repeated=orderFailureVocabulary(Array.from({length:100},(_,i)=>'error '+'failed '.repeat(i+1)+'SECRET_TOKEN').join('\n'));
 assert.equal(repeated.terms.length,12);assert.ok(repeated.terms.every(x=>x.length<=32));
 assert.equal(orderFailureVocabulary('error '+'failed '.repeat(100)).terms[0].length,32);
 assert.deepEqual(orderFailureVocabulary('x'.repeat(262148)+' EADDRINUSE'),{codes:[],terms:[]});
});
test('safe context cannot turn an unsuccessful deployment into ready or an artifact export',async()=>{
 const text='error: Missing environment variable PRIVATE_SENTINEL';
 const raw=JSON.stringify({type:'log',text})+'\n'+JSON.stringify({type:'terminal',kind:'end'})+'\n';
 const page=classifyOrderLogPage(raw,false);
 assert.equal(page.markers.recoveryReady,false);
 assert.deepEqual(page.evidence.failureVocabulary.terms,[['error','missing','environment','variable']]);
 assert.equal(JSON.stringify(page).includes('PRIVATE_SENTINEL'),false);
 const checked=await readOrderLogs('cpv_fixture','isolated-token-not-real-123',async()=>new Response(raw));
 assert.equal(checked.kind,'classified');assert.equal(checked.diagnosticCaptured,undefined);
 assert.equal(JSON.stringify(checked).includes('PRIVATE_SENTINEL'),false);
});
test('URL, email, domain and path tokens cannot contribute vocabulary-looking values',()=>{
 for(const value of ['https://server.invalid/failed?code=EADDRINUSE','error+code@database.invalid',
  '/private/error/ECONNRESET','C:\\private\\error\\SQLITE_AUTH','server.database.invalid',
  'P1001.example.invalid','../error/failed','node_modules/prisma/error','error..database']){
  assert.deepEqual(orderFailureVocabulary('error '+value+' invalid'),{codes:[],terms:[['error','invalid']]});
 }
});
test('word-boundary-heavy tokens near the input cap finish inside an external deadline',()=>{
 // A subprocess deadline can interrupt synchronous regexp backtracking;
 // a timer in the same event loop cannot. Fixtures contain no credentials.
 const moduleUrl=new URL('./order-handoff-logs.mjs',import.meta.url).href;
 const source=`import assert from 'node:assert/strict';
import {orderFailureVocabulary} from ${JSON.stringify(moduleUrl)};
for(const pair of ['a-','a.','a+','1-','1.','1+']){
 for(const count of [1024,131000]){
  const input='error '+pair.repeat(count)+' failed to start EADDRINUSE';
  assert.deepEqual(orderFailureVocabulary(input),{codes:['EADDRINUSE'],terms:[['error','failed','to','start']]});
 }
}
console.log('bounded-vocabulary-pass');`;
 const result=spawnSync(process.execPath,['--input-type=module','--eval',source],{
  env:{},encoding:'utf8',timeout:5000,maxBuffer:16384});
 assert.equal(result.error,undefined);
 assert.equal(result.signal,null);
 assert.equal(result.status,0,result.stderr);
 assert.equal(result.stdout.trim(),'bounded-vocabulary-pass');
});
