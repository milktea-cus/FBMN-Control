import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,privateDecrypt,createDecipheriv,constants} from 'node:crypto';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {sealOrderLog,captureOrderLog,incidentVersion} from './order-log-seal.mjs';
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const meta={version:incidentVersion,sourceSha:'a'.repeat(40),runId:'123',truncated:false};
function open(x){
 const key=privateDecrypt({key:pair.privateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(x.wrappedKey,'base64'));
 const cipher=createDecipheriv('aes-256-gcm',key,Buffer.from(x.iv,'base64'));
 cipher.setAAD(Buffer.from(JSON.stringify(x.header)));cipher.setAuthTag(Buffer.from(x.tag,'base64'));
 return Buffer.concat([cipher.update(Buffer.from(x.ciphertext,'base64')),cipher.final()]).toString();
}
test('original evidence is encrypted and bound to exact incident/run, not emitted as text',()=>{
 const raw='PRIVATE_SENTINEL user@example.invalid libsql://private.invalid';
 const x=sealOrderLog(raw,meta,pair.publicKey);
 assert.equal(open(x),raw);
 for(const value of ['PRIVATE_SENTINEL','user@example.invalid','libsql://private.invalid'])assert.ok(!JSON.stringify(x).includes(value));
 assert.notEqual(sealOrderLog(raw,meta,pair.publicKey).ciphertext,x.ciphertext);
 assert.throws(()=>open({...x,header:{...x.header,runId:'456'}}));
 assert.throws(()=>sealOrderLog(raw,{...meta,version:'cpv_other'},pair.publicKey));
 assert.throws(()=>sealOrderLog('x'.repeat(262149),meta,pair.publicKey));
});
test('capture is opt-in, time bounded, exact owner/main/prepare only and create-only ciphertext',()=>{
 const dir=mkdtempSync(join(tmpdir(),'fbmn-seal-test-'));
 try{
  const event={comment:{body:'/prepare fbmn order '+meta.sourceSha},issue:{number:1,state:'closed',pull_request:{url:'https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1'}}};
  const env={FBMN_ORDER_CAPTURE_LOG:'1',GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',GITHUB_ACTOR_ID:'301684921',
   GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'issue_comment',GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_ID:meta.runId,GITHUB_SHA:meta.sourceSha,
   GITHUB_EVENT_PATH:join(dir,'event.json'),RUNNER_TEMP:dir};
  writeFileSync(env.GITHUB_EVENT_PATH,JSON.stringify(event));
  writeFileSync(join(dir,'fbmn-first-schema-policy.json'),JSON.stringify({operation:'order-handoff',sourceSha:meta.sourceSha}));
  writeFileSync(join(dir,'fbmn-order-handoff-policy.json'),JSON.stringify({controlSha:meta.sourceSha,orderSha:'e48f34c9836a901dba5198618b5044acd2387355'}));
  const now=Date.parse('2026-12-12T07:00:00Z'),path=join(dir,'fbmn-order-diagnostic.json');
  assert.equal(captureOrderLog(incidentVersion,'PRIVATE',false,{},now),false);
  assert.equal(captureOrderLog('cpv_other','PRIVATE',false,env,now),false);
  assert.equal(captureOrderLog(incidentVersion,'PRIVATE',false,env,Date.parse('2026-12-14')),false);
  assert.throws(()=>captureOrderLog(incidentVersion,'PRIVATE',false,{...env,GITHUB_ACTOR_ID:'1'},now));
  assert.equal(existsSync(path),false);
  assert.equal(captureOrderLog(incidentVersion,'PRIVATE',false,env,now),true);
  assert.ok(!readFileSync(path,'utf8').includes('PRIVATE'));
  assert.equal(statSync(path).mode&0o777,0o600);
  assert.throws(()=>captureOrderLog(incidentVersion,'PRIVATE',false,env,now));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
