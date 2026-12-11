
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {handler,parseRange,validateManifest} from './worker.mjs';
import {marker,validPolicy,audience,INSTANCE_MARKER} from './instance-policy.mjs';
import {claimsAllowed} from './oidc.mjs';
const contract=JSON.parse(readFileSync(new URL('./deploy-contract.json',import.meta.url),'utf8'));
const {compatibilityDate,mainModule,modules,secretStoreId,secretName,publicBucket,preview,...identity}=contract;
const sourceSha='a'.repeat(40),fingerprint='b'.repeat(64);
const bootstrap={...identity,sourceSha,mode:'bootstrap',signerSha256:null};
const publish={...bootstrap,mode:'publish',signerSha256:fingerprint};
const now=Math.floor(Date.now()/1000);
function claims(p=bootstrap){
 return {iss:'https://token.actions.githubusercontent.com',aud:audience(p,'issue_comment'),
 sub:'repo:'+p.repository.fullName+':environment:'+p.environment,repository:p.repository.fullName,
 repository_id:String(p.repository.id),repository_owner_id:String(p.repository.ownerId),actor_id:String(p.repository.releaseActorId),
 run_attempt:'1',runner_environment:'github-hosted',ref_type:'branch',workflow_sha:sourceSha,sha:sourceSha,ref:'refs/heads/main',
 event_name:'issue_comment',workflow_ref:p.repository.fullName+'/.github/workflows/control-apk-release.yml@refs/heads/main',
 environment:p.environment,run_id:'123',iat:now,nbf:now-1,exp:now+300};
}
class Bucket{
 rows=new Map();puts=0;failLatest=false;
 async head(key){return this.rows.get(key)??null;}
 async get(key){return this.head(key);}
 async put(key,value,options={}){
  if(this.failLatest&&key==='control/latest.json'){this.failLatest=false;throw Error('interrupted latest');}
  if(options.onlyIf?.etagDoesNotMatch==='*'&&this.rows.has(key))return null;
  if(options.onlyIf?.etagMatches&&this.rows.get(key)?.etag!==options.onlyIf.etagMatches)return null;
  const bytes=typeof value==='string'?new TextEncoder().encode(value):new Uint8Array(await new Response(value).arrayBuffer());
  const obj={customMetadata:options.customMetadata??{},size:bytes.byteLength,etag:String(++this.puts),httpEtag:'"fixture"',checksums:{sha256:await crypto.subtle.digest('SHA-256',bytes)},
   text:async()=>new TextDecoder().decode(bytes),json:async()=>JSON.parse(new TextDecoder().decode(bytes))};
  this.rows.set(key,obj);return obj;
 }
}
const signingKey='_private/signing/control.json';
const fixture={p12:'ZmFrZQ==',password:'c'.repeat(48),signerSha256:fingerprint};
const req=(path,method='GET',value,headers={})=>{const body=value===undefined?undefined:JSON.stringify(value);return new Request(identity.origin+path,{method,headers:{...headers,...(body?{'content-length':String(new TextEncoder().encode(body).length)}:{})},body});};
async function env(){
 const e={RELEASES:new Bucket(),SIGNING_BACKUP:new Bucket(),FBMN_CONTROL_WRAP_KEY:{get:async()=>'d'.repeat(64)}};
 await e.RELEASES.put(INSTANCE_MARKER,JSON.stringify(marker(bootstrap,'release')));
 await e.SIGNING_BACKUP.put(INSTANCE_MARKER,JSON.stringify(marker(bootstrap,'backup')));
 return e;
}
test('exact Control target, policy modes and OIDC claims; no NPP or other SHA',()=>{
 assert.ok(validPolicy(bootstrap));assert.ok(validPolicy(publish));assert.ok(claimsAllowed(claims(),bootstrap,now));
 for(const changes of [{applicationId:'vn.fbmn.sales'},{bucket:'fbmn-order-admin-releases'},{signerSha256:fingerprint},{sourceSha:'bad'}])
  assert.equal(validPolicy({...bootstrap,...changes}),false);
 for(const changes of [{repository_id:'1487165614'},{actor_id:'1'},{sha:'e'.repeat(40),workflow_sha:'e'.repeat(40)},
    {event_name:'workflow_dispatch'},{run_attempt:'2'},{aud:audience(publish,'issue_comment')}])
  assert.equal(claimsAllowed({...claims(),...changes},bootstrap,now),false);
});
test('signer bootstrap is private, immutable, backed up and recovers one interrupted copy',async()=>{
 const e=await env(),h=handler(bootstrap,async()=>claims());
 const denied=handler(bootstrap,async()=>null);
 assert.equal((await denied(req('/internal/v1/control/signing','PUT',fixture),e)).status,401);
 assert.equal(await e.RELEASES.head(signingKey),null);
 assert.equal((await h(req('/internal/v1/control/signing','PUT',fixture),e)).status,201);
 const primary=await (await e.RELEASES.get(signingKey)).text(),backup=await (await e.SIGNING_BACKUP.get(signingKey)).text();
 assert.equal(primary,backup);assert.ok(!primary.includes(fixture.password)&&!primary.includes(fixture.p12));
 assert.equal((await h(req('/internal/v1/control/signing','PUT',fixture),e)).status,409);
 assert.deepEqual(await (await h(req('/internal/v1/control/signing'),e)).json(),fixture);
 assert.equal((await h(req('/'+signingKey),e)).status,404);
 assert.equal((await h(req('/v1/apps/control/latest'),e)).status,404);
 e.RELEASES.rows.delete(signingKey);
 assert.deepEqual(await (await h(req('/internal/v1/control/signing'),e)).json(),fixture);
 assert.equal(await (await e.RELEASES.get(signingKey)).text(),backup);
 const p=handler(publish,async()=>claims(publish));
 assert.equal((await p(req('/internal/v1/control/signing','PUT',fixture),e)).status,403);
 assert.deepEqual(await (await p(req('/internal/v1/control/signing'),e)).json(),fixture);
 e.SIGNING_BACKUP.rows.delete(signingKey);
 assert.equal((await p(req('/internal/v1/control/signing'),e)).status,500);
});
test('wrong bucket marker, signer, mode and package fail closed',async()=>{
 const e=await env(),h=handler(bootstrap,async()=>claims());
 await e.SIGNING_BACKUP.put(INSTANCE_MARKER,JSON.stringify(marker(bootstrap,'release')));
 assert.equal((await h(req('/internal/v1/control/signing','PUT',fixture),e)).status,503);
 assert.equal((await h(req('/internal/v1/control/releases/1/apk','PUT',fixture),e)).status,503);
 assert.equal((await h(req('/v1/apps/admin/latest'),e)).status,404);
 assert.equal((await handler({...publish,bucket:'other'},async()=>claims(publish))(req('/health'),e)).status,503);
 const m={schema:1,app:'control',channel:'control',packageName:publish.applicationId,signerSha256:fingerprint,
 versionCode:1,versionName:'0.1.0',minSupportedVersionCode:1,size:1,sha256:'e'.repeat(64),
 objectKey:'control/releases/1/fbmn-control.apk',notes:'release',releasedAt:'2026-12-11T00:00:00.000Z'};
 assert.equal(validateManifest(m,'control',1,publish),true);
 assert.equal(validateManifest({...m,signerSha256:'a'.repeat(64)},'control',1,publish),false);
 assert.equal(validateManifest({...m,packageName:'vn.fbmn.sales'},'control',1,publish),false);
 assert.deepEqual(parseRange('bytes=8-',10),{offset:8,length:2});
 assert.equal(parseRange('bytes=10-',10),false);
});
test('publish immutable APK plus monotonic latest only after encrypted signer readback',async()=>{
 const e=await env(),h=handler(bootstrap,async()=>claims());
 assert.equal((await h(req('/internal/v1/control/signing','PUT',fixture),e)).status,201);
 const p=handler(publish,async()=>claims(publish)),bytes=new Uint8Array([1,2,3,4]);
 const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
 const prefix='/internal/v1/control/releases/1', candidate={'x-candidate-sha256':'f'.repeat(64)};
 const stage=()=>new Request(identity.origin+prefix+'/apk',{method:'PUT',headers:{...candidate,'content-length':'4','x-apk-sha256':sha},body:bytes});
 assert.deepEqual(await (await p(req(prefix+'/state','GET',undefined,candidate),e)).json(),{status:'missing'});
 assert.equal((await p(stage(),e)).status,201);
 assert.deepEqual(await (await p(req(prefix+'/state','GET',undefined,candidate),e)).json(),{status:'staged',size:4,sha256:sha});
 const m={schema:1,app:'control',channel:'control',packageName:publish.applicationId,signerSha256:fingerprint,
 versionCode:1,versionName:'0.1.0',minSupportedVersionCode:1,size:4,sha256:sha,
 objectKey:'control/releases/1/fbmn-control.apk',notes:'release',releasedAt:'2026-12-11T00:00:00.000Z'};
 e.RELEASES.failLatest=true;
 assert.equal((await p(req(prefix+'/promote','POST',m,candidate),e)).status,500);
 const historyKey='control/releases/1/manifest.json';
 const initialHistory=await (await e.RELEASES.get(historyKey)).text();
 assert.equal(await e.RELEASES.get('control/latest.json'),null);
 assert.deepEqual(await (await p(req(prefix+'/state','GET',undefined,candidate),e)).json(),{status:'recorded',size:4,sha256:sha,manifest:m});
 const retry=handler(publish,async()=>({...claims(publish),run_id:'124'}));
 const differentTime={...m,releasedAt:'2026-12-11T00:10:00.000Z'};
 assert.equal((await retry(req(prefix+'/promote','POST',{...differentTime,notes:'changed'},candidate),e)).status,409);
 const promoted=await retry(req(prefix+'/promote','POST',differentTime,candidate),e);
 assert.equal(promoted.status,200);assert.deepEqual(await promoted.json(),m);
 assert.equal(await (await e.RELEASES.get(historyKey)).text(),initialHistory);
 assert.deepEqual(await (await retry(req('/v1/apps/control/latest'),e)).json(),{...m,downloadUrl:'/v1/apps/control/download/1.apk'});
 const writes=e.RELEASES.puts+e.SIGNING_BACKUP.puts;
 assert.deepEqual(await (await retry(req(prefix+'/state','GET',undefined,candidate),e)).json(),{status:'published',size:4,sha256:sha,manifest:m});
 assert.equal(e.RELEASES.puts+e.SIGNING_BACKUP.puts,writes);
 assert.equal((await retry(req(prefix+'/state','GET',undefined,{'x-candidate-sha256':'a'.repeat(64)}),e)).status,409);
 const other={...publish,sourceSha:'e'.repeat(40)};
 const otherClaims={...claims(other),sha:other.sourceSha,workflow_sha:other.sourceSha};
 assert.equal((await handler(other,async()=>otherClaims)(req(prefix+'/state','GET',undefined,candidate),e)).status,409);
 assert.equal((await retry(req(prefix+'/promote','POST',m,candidate),e)).status,409);
 assert.equal((await retry(stage(),e)).status,409);
 const head=await retry(req('/v1/apps/control/install.apk','HEAD',undefined,{Range:'bytes=0-0'}),e);
 assert.equal(head.status,200);assert.equal(head.headers.get('content-length'),'4');
 assert.equal(head.headers.get('content-range'),null);assert.equal(await head.text(),'');
 // Public delivery must work after the signing/publishing gate is disabled.
 const locked=handler({...publish,mode:'disabled'},async()=>{throw Error('public route must not require auth');});
 const clean=await locked(req('/v1/apps/control/latest'),e);
 const tracked=await locked(req('/v1/apps/control/latest?utm_source=chat&version=999&objectKey=_private%2Fsigning%2Fcontrol.json'),e);
 assert.equal(clean.status,200);assert.equal(tracked.status,200);
 assert.deepEqual(await clean.json(),await tracked.json());
 for(const path of ['/v1/apps/control/install.apk','/v1/apps/control/download/1.apk']){
  for(const suffix of ['', '?utm_source=chat&version=999']){
   const h=await locked(req(path+suffix,'HEAD',undefined,{Range:'bytes=0-0'}),e);
   assert.equal(h.status,200);assert.equal(h.headers.get('content-length'),'4');
   assert.equal(h.headers.get('content-disposition'),'attachment; filename="fbmn-control.apk"');
   assert.equal(h.headers.get('content-range'),null);assert.equal(await h.text(),'');
  }
 }
 assert.equal((await locked(req('/v1/apps/control/download/2.apk?version=1','HEAD'),e)).status,404);
 assert.equal((await locked(req('/v1/apps/control/install.apk?utm_source=chat','POST',{}),e)).status,404);
 assert.equal((await locked(req('/internal/v1/control/signing?utm_source=chat'),e)).status,404);
 assert.equal((await locked(req('/_private/signing/control.json?utm_source=chat'),e)).status,404);
 assert.equal((await locked(new Request('https://other.example/v1/apps/control/latest?source=chat'),e)).status,403);
 assert.equal(e.RELEASES.puts+e.SIGNING_BACKUP.puts,writes);
 // A tampered latest pointer or a lower version is never recoverable.
 await e.RELEASES.put('control/latest.json',JSON.stringify({...m,notes:'tampered'}));
 assert.equal((await retry(req(prefix+'/state','GET',undefined,candidate),e)).status,409);
 await e.RELEASES.put('control/latest.json',JSON.stringify({...m,versionCode:2,objectKey:'control/releases/2/fbmn-control.apk'}));
 assert.equal((await retry(req(prefix+'/state','GET',undefined,candidate),e)).status,409);
});
