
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
 rows=new Map();puts=0;
 async head(key){return this.rows.get(key)??null;}
 async get(key){return this.head(key);}
 async put(key,value,options={}){
  if(options.onlyIf?.etagDoesNotMatch==='*'&&this.rows.has(key))return null;
  if(options.onlyIf?.etagMatches&&this.rows.get(key)?.etag!==options.onlyIf.etagMatches)return null;
  const bytes=typeof value==='string'?new TextEncoder().encode(value):new Uint8Array(await new Response(value).arrayBuffer());
  const obj={size:bytes.byteLength,etag:String(++this.puts),httpEtag:'"fixture"',checksums:{sha256:await crypto.subtle.digest('SHA-256',bytes)},
   text:async()=>new TextDecoder().decode(bytes),json:async()=>JSON.parse(new TextDecoder().decode(bytes))};
  this.rows.set(key,obj);return obj;
 }
}
const signingKey='_private/signing/control.json';
const fixture={p12:'ZmFrZQ==',password:'c'.repeat(48),signerSha256:fingerprint};
const req=(path,method='GET',value)=>{const body=value===undefined?undefined:JSON.stringify(value);return new Request(identity.origin+path,{method,headers:body?{'content-length':String(new TextEncoder().encode(body).length)}:{},body});};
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
 const prefix='/internal/v1/control/releases/1';
 const stage=()=>new Request(identity.origin+prefix+'/apk',{method:'PUT',headers:{'content-length':'4','x-apk-sha256':sha},body:bytes});
 assert.equal((await p(stage(),e)).status,201);
 const m={schema:1,app:'control',channel:'control',packageName:publish.applicationId,signerSha256:fingerprint,
 versionCode:1,versionName:'0.1.0',minSupportedVersionCode:1,size:4,sha256:sha,
 objectKey:'control/releases/1/fbmn-control.apk',notes:'release',releasedAt:'2026-12-11T00:00:00.000Z'};
 assert.equal((await p(req(prefix+'/promote','POST',m),e)).status,200);
 assert.deepEqual(await (await p(req('/v1/apps/control/latest'),e)).json(),{...m,downloadUrl:'/v1/apps/control/download/1.apk'});
 assert.equal((await p(req(prefix+'/promote','POST',m),e)).status,409);
 assert.equal((await p(stage(),e)).status,409);
});
