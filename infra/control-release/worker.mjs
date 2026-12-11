import { authorize, claimsAllowed, bytes64, JWKS_SNAPSHOT_KEY, JWKS_MAX_BYTES } from './oidc.mjs';
import { validPolicy, verifyBinding } from './instance-policy.mjs';
const HASH = /^[a-f0-9]{64}$/;
const MAX_APK = 100 * 1024 * 1024;
const NO_STORE = {'cache-control':'no-store','x-content-type-options':'nosniff'};
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = bytes => btoa(String.fromCharCode(...bytes));
const hex = bytes => Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,'0')).join('');
const json = (value,status=200) => Response.json(value,{status,headers:NO_STORE});
const error = (status,code) => json({error:code},status);
const createOnly = () => ({etagDoesNotMatch:'*'});
const validCode = n => Number.isSafeInteger(n) && n > 0 && n <= 2100000000;
const apkKey = (ch,v) => ch+'/releases/'+v+'/fbmn-'+ch+'.apk';
const historyKey = (ch,v) => ch+'/releases/'+v+'/manifest.json';
const signingKey = ch => '_private/signing/'+ch+'.json';
// Bootstrap and publishing are separate provider-controlled modes, and the
// OIDC audience and source SHA are pinned to the current operation.
const canBootstrap = (env,claims,policy) => claimsAllowed(claims,policy) && policy.mode==='bootstrap' && policy.signerSha256===null;
const canPublish = (env,claims,policy) => claimsAllowed(claims,policy) && policy.mode==='publish' && HASH.test(policy.signerSha256);
export function validateManifest(m,ch,v,policy) {
  return validPolicy(policy) && m && ch==='control' && m.schema === 1 && m.app === ch && m.channel === ch &&
    m.packageName === policy.applicationId && m.signerSha256 === policy.signerSha256 && validCode(v) && m.versionCode === v &&
    typeof m.versionName === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-.][A-Za-z0-9.-]+)?$/.test(m.versionName) &&
    m.versionName.length <= 64 && validCode(m.minSupportedVersionCode) && m.minSupportedVersionCode <= v &&
    Number.isSafeInteger(m.size) && m.size > 0 && m.size <= MAX_APK &&
    typeof m.sha256 === 'string' && HASH.test(m.sha256) && typeof m.signerSha256 === 'string' && HASH.test(m.signerSha256) &&
    m.objectKey === apkKey(ch,v) && typeof m.notes === 'string' && m.notes.length >= 1 && m.notes.length <= 2000 &&
    typeof m.releasedAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(m.releasedAt) &&
    Number.isFinite(Date.parse(m.releasedAt));
}
function cleanManifest(m) {
  const {schema,app,channel,packageName,versionCode,versionName,minSupportedVersionCode,size,sha256,signerSha256,objectKey,notes,releasedAt}=m;
  return {schema,app,channel,packageName,versionCode,versionName,minSupportedVersionCode,size,sha256,signerSha256,objectKey,notes,releasedAt};
}
async function readLatest(bucket,ch,policy) {
  const obj = await bucket.get(ch+'/latest.json');
  if (!obj) return null;
  if (!Number.isSafeInteger(obj.size)||obj.size<1||obj.size>16384) throw Error('invalid manifest size');
  const value = await obj.json();
  if (!validateManifest(value,ch,value.versionCode,policy)) throw Error('invalid manifest');
  return {value,etag:obj.etag};
}
async function boundedJson(req,max) {
  const len = Number(req.headers.get('content-length'));
  if (!Number.isSafeInteger(len) || len <= 0 || len > max) throw Error('invalid length');
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength !== len) throw Error('length mismatch');
  return JSON.parse(dec.decode(bytes));
}
async function wrappingKey(env,ch) {
  const secret = await env.FBMN_CONTROL_WRAP_KEY.get();
  if (ch!=='control' || typeof secret !== 'string' || !HASH.test(secret)) throw Error('wrap config');
  return crypto.subtle.importKey('raw',Uint8Array.from(secret.match(/../g),s=>parseInt(s,16)),'AES-GCM',false,['encrypt','decrypt']);
}
function validSigning(s) {
  return s && typeof s.p12 === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(s.p12) &&
    s.p12.length <= 40000 && typeof s.password === 'string' && /^[a-f0-9]{48}$/.test(s.password) &&
    typeof s.signerSha256 === 'string' && HASH.test(s.signerSha256);
}
const aad=(policy,ch)=>enc.encode(policy.instanceId+':'+policy.repository.id+':'+signingKey(ch));
async function readSigningRecord(bucket,ch){
 const obj=await bucket.get(signingKey(ch));
 if(!obj)return null;
 if(!Number.isSafeInteger(obj.size)||obj.size<1||obj.size>100000)throw Error('signing record size');
 const text=await obj.text(), record=JSON.parse(text);
 if(record.schema!==1||record.instanceId!=='fbmn-control'||typeof record.iv!=='string'||
    typeof record.ciphertext!=='string'||bytes64(record.iv).length!==12)throw Error('signing record shape');
 return {text,record};
}
async function copySigner(bucket,ch,text){
 const put=await bucket.put(signingKey(ch),text,{onlyIf:createOnly()});
 if(!put){
  const found=await readSigningRecord(bucket,ch);
  if(found?.text!==text)throw Error('signing conflict');
 }
}
async function loadSigning(bucket,env,ch,policy,repair=false){
 const backup=env.SIGNING_BACKUP;
 let [a,b]=await Promise.all([readSigningRecord(bucket,ch),readSigningRecord(backup,ch)]);
 if(!a&&!b)return null;
 if(a&&b&&a.text!==b.text)throw Error('signing copies disagree');
 const {text,record}=a??b;
 const key=await wrappingKey(env,ch);
 const value=JSON.parse(dec.decode(await crypto.subtle.decrypt(
   {name:'AES-GCM',iv:bytes64(record.iv),additionalData:aad(policy,ch)},key,bytes64(record.ciphertext))));
 if(!validSigning(value)||(policy.signerSha256!==null&&value.signerSha256!==policy.signerSha256))throw Error('invalid signing record');
 // A crash after one immutable write never generates a second key. Repair
 // only during bootstrap after authenticating/decrypting the existing record.
 if(!a||!b){
  if(!repair)throw Error('signing backup missing');
  if(!a)await copySigner(bucket,ch,text);
  if(!b)await copySigner(backup,ch,text);
  [a,b]=await Promise.all([readSigningRecord(bucket,ch),readSigningRecord(backup,ch)]);
  if(a?.text!==text||b?.text!==text)throw Error('signing backup unverified');
 }
 return value;
}
async function initSigning(req,bucket,env,ch,policy){
 if(await bucket.head(signingKey(ch))||await env.SIGNING_BACKUP.head(signingKey(ch))||await bucket.head(ch+'/latest.json'))
   return error(409,'signing_already_initialized');
 const s=await boundedJson(req,50000);
 if(!validSigning(s))return error(400,'invalid_signing');
 const key=await wrappingKey(env,ch),iv=crypto.getRandomValues(new Uint8Array(12));
 const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(policy,ch)},key,
   enc.encode(JSON.stringify({p12:s.p12,password:s.password,signerSha256:s.signerSha256})));
 const text=JSON.stringify({schema:1,instanceId:policy.instanceId,iv:b64(iv),ciphertext:b64(new Uint8Array(ciphertext))});
 // The independent backup is written create-only first, then mirrored to the
 // release bucket. No public route exposes either record, even encrypted.
 const saved=await env.SIGNING_BACKUP.put(signingKey(ch),text,{onlyIf:createOnly()});
 if(!saved)return error(409,'signing_already_initialized');
 await copySigner(bucket,ch,text);
 const restored=await loadSigning(bucket,env,ch,policy);
 if(restored?.signerSha256!==s.signerSha256)throw Error('signing readback');
 return json({signerSha256:s.signerSha256},201);
}
export function parseRange(value,size) {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1]&&!match[2])) return false;
  const start = match[1] ? Number(match[1]) : Math.max(0,size-Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size-1,Number(match[2])) : size-1;
  if (!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start) return false;
  return {offset:start,length:end-start+1};
}
function objectMatches(obj,size,sha) {
  return !!obj && obj.size === size && !!obj.checksums?.sha256 && hex(obj.checksums.sha256) === sha;
}
async function download(req,bucket,key,head,cache='no-store') {
  const h = new Headers({...NO_STORE,'cache-control':cache,'content-type':'application/vnd.android.package-archive',
    'accept-ranges':'bytes','etag':head.httpEtag,'content-disposition':'attachment; filename="'+key.split('/').at(-1)+'"'});
  const range = req.method!=='GET' || (req.headers.has('if-range') && req.headers.get('if-range')!==head.httpEtag) ? null : parseRange(req.headers.get('range'),head.size);
  if (range===false) {h.set('content-range','bytes */'+head.size);return new Response(null,{status:416,headers:h});}
  h.set('content-length',String(range?range.length:head.size));
  if(range) h.set('content-range','bytes '+range.offset+'-'+(range.offset+range.length-1)+'/'+head.size);
  const status=range?206:200;
  if(req.method==='HEAD') return new Response(null,{status,headers:h});
  const obj = await bucket.get(key,range?{range,onlyIf:{etagMatches:head.etag}}:{onlyIf:{etagMatches:head.etag}});
  if(!obj?.body) return error(409,'object_changed');
  // Workers ignores a manual Content-Length on a generic ReadableStream.
  // FixedLengthStream provides the actual length and errors on truncated/oversize bodies.
  const {readable,writable}=new FixedLengthStream(range?range.length:head.size);
  // pipeTo propagates source/length errors to the response; do not await before returning.
  void obj.body.pipeTo(writable).catch(()=>{});
  return new Response(readable,{status,headers:h});
}
// Bind an immutable signed object to the exact reviewed unsigned candidate
// and source. The same authorized release can recover after any lost response;
// a different commit, candidate, version or signer cannot adopt the object.
const candidateHash=req=>req.headers.get('x-candidate-sha256')||'';
function stageIdentity(head,claims,policy,candidate){
  return !!head && HASH.test(candidate) && Number.isSafeInteger(head.size) &&
    head.size>0 && head.size<=MAX_APK && !!head.checksums?.sha256 &&
    HASH.test(hex(head.checksums.sha256)) &&
    head.customMetadata?.sourceSha===claims.sha &&
    head.customMetadata?.candidateSha256===candidate &&
    head.customMetadata?.signerSha256===policy.signerSha256;
}
function sameManifest(a,b,ignoreTime=false){
  const x=cleanManifest(a),y=cleanManifest(b);
  return Object.keys(x).every(k=>(ignoreTime&&k==='releasedAt')||x[k]===y[k]);
}
async function readHistory(bucket,ch,v){
  const obj=await bucket.get(historyKey(ch,v));
  if(!obj)return null;
  if(!Number.isSafeInteger(obj.size)||obj.size<1||obj.size>16384)throw Error('invalid history size');
  return await obj.json();
}
function historyMatches(history,head,ch,v,claims,policy,candidate){
  return !!history && validateManifest(history,ch,v,policy) &&
    history.sourceSha===claims.sha && history.candidateSha256===candidate &&
    typeof history.runId==='string' && /^[0-9]+$/.test(history.runId) &&
    objectMatches(head,history.size,history.sha256);
}
async function releaseState(req,bucket,ch,v,claims,policy){
  const candidate=candidateHash(req);
  if(!HASH.test(candidate))return error(400,'invalid_candidate');
  const current=await readLatest(bucket,ch,policy);
  if(current&&v<current.value.versionCode)return error(409,'non_monotonic_version');
  const head=await bucket.head(apkKey(ch,v)), history=await readHistory(bucket,ch,v);
  if(!head){
    if(history||current?.value.versionCode===v)return error(409,'release_state_conflict');
    return json({status:'missing'});
  }
  if(!stageIdentity(head,claims,policy,candidate))return error(409,'immutable_apk');
  if(history&&!historyMatches(history,head,ch,v,claims,policy,candidate))
    return error(409,'immutable_manifest');
  const published=current?.value.versionCode===v;
  if(published&&(!history||!sameManifest(current.value,history)))
    return error(409,'release_state_conflict');
  return json({status:published?'published':history?'recorded':'staged',
    size:head.size,sha256:hex(head.checksums.sha256),
    ...(history?{manifest:cleanManifest(history)}:{})});
}
async function stage(req,bucket,ch,v,claims,policy) {
  const size=Number(req.headers.get('content-length')), sha=req.headers.get('x-apk-sha256')||'', candidate=candidateHash(req);
  if (!Number.isSafeInteger(size)||size<=0||size>MAX_APK||!HASH.test(sha)||!HASH.test(candidate)||!req.body)
    return error(400,'invalid_apk');
  const current=await readLatest(bucket,ch,policy);
  if(current && v<=current.value.versionCode) return error(409,'non_monotonic_version');
  const key=apkKey(ch,v), old=await bucket.head(key);
  if(old) return stageIdentity(old,claims,policy,candidate)&&objectMatches(old,size,sha)
    ?json({size,sha256:sha,alreadyStaged:true}):error(409,'immutable_apk');
  if(await readHistory(bucket,ch,v))return error(409,'release_state_conflict');
  const saved=await bucket.put(key,req.body,{onlyIf:createOnly(),sha256:sha,
    customMetadata:{sourceSha:claims.sha,candidateSha256:candidate,signerSha256:policy.signerSha256},
    httpMetadata:{contentType:'application/vnd.android.package-archive'}});
  if(!saved) return error(409,'immutable_apk');
  if(!stageIdentity(saved,claims,policy,candidate)||!objectMatches(saved,size,sha))return error(409,'checksum_mismatch');
  return json({size,sha256:sha},201);
}
async function promote(req,bucket,env,ch,v,claims,policy) {
  const raw=await boundedJson(req,12000), candidate=candidateHash(req);
  if(!HASH.test(candidate)||!validateManifest(raw,ch,v,policy)) return error(400,'invalid_manifest');
  let m=cleanManifest(raw);
  const current=await readLatest(bucket,ch,policy);
  if(current && v<=current.value.versionCode) return error(409,'non_monotonic_version');
  if(current && m.minSupportedVersionCode<current.value.minSupportedVersionCode) return error(409,'min_version_regression');
  const signing=await loadSigning(bucket,env,ch,policy);
  if(!signing || signing.signerSha256!==m.signerSha256 || (current && current.value.signerSha256!==m.signerSha256)) return error(409,'signer_mismatch');
  const head=await bucket.head(m.objectKey);
  if(!stageIdentity(head,claims,policy,candidate)||!objectMatches(head,m.size,m.sha256))
    return error(409,'artifact_not_verified');
  const history={...m,sourceSha:claims.sha,candidateSha256:candidate,runId:claims.run_id};
  const hk=historyKey(ch,v);
  if(!await bucket.put(hk,JSON.stringify(history),{onlyIf:createOnly()})) {
    const prior=await readHistory(bucket,ch,v);
    if(!historyMatches(prior,head,ch,v,claims,policy,candidate)||!sameManifest(prior,m,true))
      return error(409,'immutable_manifest');
    // Preserve the first immutable history's time and provenance. A retry
    // neither replaces that history nor bypasses the latest CAS.
    m=cleanManifest(prior);
  }
  const saved=await bucket.put(ch+'/latest.json',JSON.stringify(m),{onlyIf:current?{etagMatches:current.etag}:createOnly(),
    httpMetadata:{contentType:'application/json',cacheControl:'no-store'}});
  if(!saved) return error(409,'latest_conflict');
  return json(m);
}
// Only the authenticated Cloudflare account operator can provision this public-key
// snapshot through the management plane. No Worker route writes this object.
async function readJwksSnapshot(bucket) {
  const object = await bucket.get(JWKS_SNAPSHOT_KEY);
  if (!object) return null;
  if (!Number.isSafeInteger(object.size) || object.size < 1 || object.size > JWKS_MAX_BYTES)
    throw Error('invalid snapshot size');
  return await object.json();
}
export function handler(config,auth=authorize) {
  const policy=validPolicy(config)?structuredClone(config):null;
  return async (req,env) => {
    try {
      if(!policy) return error(503,'not_configured');
      const url=new URL(req.url);
      if(url.origin!==policy.origin) return error(403,'wrong_origin');

      const pub=/^\/v1\/apps\/(control)\/(latest|install\.apk|download\/(\d+)\.apk)$/.exec(url.pathname);
      // Browsers and share links can append tracking parameters. Ignore them
      // only on the fixed, public, read-only routes; never select an object,
      // version, signer or authorization policy from query parameters.
      const publicRead=!!pub&&['GET','HEAD'].includes(req.method);
      if((url.search||url.hash)&&!publicRead)return error(404,'not_found');
      const bucket=env.RELEASES;
      if(!await verifyBinding(bucket,policy)) return error(503,'wrong_binding');
      if(url.pathname==='/health' && req.method==='GET') return json({ok:true});
      if(publicRead) {
        const [,ch,op,ver]=pub;
        if(policy.signerSha256===null)return error(404,'no_release');
        const current=await readLatest(bucket,ch,policy);
        if(!current) return error(404,'no_release');
        const m=current.value;
        if(op==='latest') return req.method==='HEAD'?new Response(null,{headers:NO_STORE}):json({...cleanManifest(m),downloadUrl:'/v1/apps/'+ch+'/download/'+m.versionCode+'.apk'});
        if(ver && ver!==String(m.versionCode)) return error(404,'version_not_current');
        const head=await bucket.head(m.objectKey);
        if(!objectMatches(head,m.size,m.sha256)) return error(503,'artifact_unavailable');
        return await download(req,bucket,m.objectKey,head);
      }
      // Read-only diagnostic. Never reads/decrypts signing material or mutates R2.
      // Fixed failure labels disclose no token, claim values, key data or exception text.
      if(url.pathname==='/internal/v1/verify' && req.method==='GET') {
        let reason='unauthorized', oidcKeySource='unknown';
        const claims=await auth(req,undefined,r=>{reason=r;},{
          policy, loadSnapshot:()=>readJwksSnapshot(bucket), reportSource:s=>{oidcKeySource=s;}
        });
        if(!claimsAllowed(claims,policy)) return json({error:'unauthorized',stage:reason},401);
        if(!await verifyBinding(env.SIGNING_BACKUP,policy,'backup'))return error(503,'wrong_backup_binding');
        let wrapKeysReady=false;
        try { await wrappingKey(env,'control'); wrapKeysReady=true; } catch {}
        return json({ok:true,wrapKeysReady,oidcKeySource,mode:policy.mode,
          sourceSha:policy.sourceSha,signerSha256:policy.signerSha256,
          signingInitialized:!!await bucket.head(signingKey('control')),
          backupInitialized:!!await env.SIGNING_BACKUP.head(signingKey('control'))});
      }
      const path=/^\/internal\/v1\/(control)\/(signing|releases\/(\d+)\/(apk|promote|state))$/.exec(url.pathname);
      if(!path) return error(404,'not_found');
      const claims=await auth(req,undefined,undefined,{policy,loadSnapshot:()=>readJwksSnapshot(bucket)});
      if(!claimsAllowed(claims,policy)) return error(401,'unauthorized');
      const [,ch,op,ver,action]=path;
      if(!await verifyBinding(env.SIGNING_BACKUP,policy,'backup'))return error(503,'wrong_backup_binding');
      if(op==='signing') {
        if(req.method==='PUT') {
          if(!canBootstrap(env,claims,policy)) return error(403,'bootstrap_disabled');
          return await initSigning(req,bucket,env,ch,policy);
        }
        if(req.method==='GET') {
          if(!canBootstrap(env,claims,policy) && !canPublish(env,claims,policy))
            return error(403,'signing_access_disabled');
          const s=await loadSigning(bucket,env,ch,policy,canBootstrap(env,claims,policy));
          return s?json(s):error(404,'signing_missing');
        }
        return error(405,'method_not_allowed');
      }
      const v=Number(ver);
      if(!validCode(v)||String(v)!==ver) return error(400,'invalid_version');
      if(!canPublish(env,claims,policy)) return error(403,'publish_disabled');
      if(action==='state' && req.method==='GET') return await releaseState(req,bucket,ch,v,claims,policy);
      if(action==='apk' && req.method==='PUT') return await stage(req,bucket,ch,v,claims,policy);
      if(action==='apk' && req.method==='GET') {
        const key=apkKey(ch,v),head=await bucket.head(key);
        if(!head)return error(404,'not_staged');
        if(!stageIdentity(head,claims,policy,candidateHash(req)))return error(409,'immutable_apk');
        return await download(req,bucket,key,head);
      }
      if(action==='promote' && req.method==='POST') return await promote(req,bucket,env,ch,v,claims,policy);
      return error(405,'method_not_allowed');
    } catch { return error(500,'release_operation_failed'); }
  };
}
export default {fetch(req,env){
 try{
  if(typeof env.FBMN_CONTROL_RELEASE_POLICY!=='string'||env.FBMN_CONTROL_RELEASE_POLICY.length>8192)return error(503,'not_configured');
  return handler(JSON.parse(env.FBMN_CONTROL_RELEASE_POLICY))(req,env);
 }catch{return error(503,'not_configured');}
}};
