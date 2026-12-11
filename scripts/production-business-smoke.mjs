import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createClient} from '@libsql/client';
import {initializeFresh,inspectFresh} from './first-schema-core.mjs';
import {businessConfig,businessServer,verifyBusinessSchema} from './production-control-business.mjs';
import {readonlyControlConfig,readonlyControlServer,verifyControlSchema} from './production-control-config.mjs';
import {resolverConfig} from './resolver/config.mjs';
const require=createRequire(import.meta.url);
const {createDb}=require('./dist/src/db.js');
const {AdminAuth}=require('./dist/src/admin-auth.js');
const {newSecret}=require('./dist/src/validation.js');
const {resolverService}=require('./resolver/resolver.js');
const plan=JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8'));
const user={id:'01234567-89ab-4def-8123-456789abcdef',email:'fixture@example.com',emailVerified:true};
const key=newSecret(),link='https://links.example.com';
const env={DATABASE_URL:'libsql://fbmn-control-milktea.aws-ap-southeast-1.turso.io',TURSO_AUTH_TOKEN:'fixture',
 FBMN_CONTROL_SUPER_ADMINS_JSON:JSON.stringify([{subject:user.id,email:user.email}]),
 FBMN_LINK_ORIGIN:link,FBMN_RESOLVER_LOOKUP_KEY:key};
assert.equal(businessConfig(env,plan).linkOrigin,link);
const {FBMN_RESOLVER_LOOKUP_KEY:unusedLookup,...readonlyEnv}=env;
assert.equal(readonlyControlConfig(readonlyEnv,plan).linkOrigin,link);
assert.throws(()=>businessConfig(readonlyEnv,plan));
assert.throws(()=>readonlyControlConfig({...readonlyEnv,FBMN_LINK_ORIGIN:'https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build'},plan));
for(const extra of [{DATABASE_URL:'libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io'},
 {FBMN_RESOLVER_LOOKUP_KEY:''},{FBMN_RELAY_DB_URL:'fixture'},{FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT:'fixture'},
 {FBMN_CONTROL_ORIGIN:'https://elsewhere.example.com'},{FBMN_LINK_ORIGIN:'https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build'}]){
 assert.throws(()=>businessConfig({...env,...extra},plan));
}
const resolverEnv={FBMN_RESOLVER_LOOKUP_KEY:key};
assert.equal(resolverConfig(resolverEnv).key,key);
for(const extra of [{DATABASE_URL:'fixture'},{TURSO_AUTH_TOKEN:'fixture'},{FBMN_CONTROL_SUPER_ADMINS_JSON:'fixture'},
 {FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT:'fixture'},{FBMN_RELAY_WRAP_KEY:'fixture'},
 {FBMN_CONTROL_ORIGIN:'https://other.example.com'},{FBMN_RESOLVER_LOOKUP_KEY:''}])
 assert.throws(()=>resolverConfig({...resolverEnv,...extra}));
const dir=mkdtempSync(join(tmpdir(),'fbmn-business-smoke-')),url='file:'+join(dir,'control.db');
const client=createClient({url});let db,server,resolver;
const listen=async s=>{await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});return 'http://127.0.0.1:'+s.address().port;};
const close=async s=>{if(s?.listening)await new Promise(resolve=>s.close(resolve));};
const post=(base,path,body,token)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
const admin=new AdminAuth('https://ep-fixture.neonauth.us-east-1.aws.neon.tech/neondb/auth','https://control.example.com',[{subject:user.id,email:user.email}],async(path,opts)=>{
 if(opts?.headers?.Cookie!=='__Secure-neon-auth.session_token=fixture-session')return Response.json(null);
 return Response.json({user,session:{userId:user.id,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()}});
});
const inventory={repoId:1001,repoOwnerId:100,releaseIssue:2,repoFullName:'fixture/npp-a',displayName:'Fixture',
 apiOrigin:'https://api.example.com',pagesOrigin:'https://npp-a.pages.dev',imageOrigin:'https://image.example.com',releaseOrigin:'https://release.example.com',
 tursoUrl:'libsql://fixture.turso.io',neonAuthUrl:'https://ep-fixture-npp.neonauth.us-east-1.aws.neon.tech/neondb/auth',
 adminApplicationId:'vn.fbmn.fixture',prismaProjectId:'project-fixture',prismaServiceId:'service-fixture',databaseProjectId:'group-fixture',
 databaseId:'db-fixture',cloudflareAccountId:'a'.repeat(32),pagesProject:'npp-a',imageWorker:'fixture-img',imageBucket:'fixture-img',
 releaseWorker:'fixture-apk',releaseBucket:'fixture-apk',neonProjectId:'neon-fixture',firebaseAdminProjectId:'firebase-fixture',
 firebaseAdminAppId:'1:123:android:abcdef',adminSignerSha256:'a'.repeat(64)};
try{
 await assert.rejects(()=>verifyBusinessSchema(client,plan));
 await initializeFresh(client,plan);
 await verifyBusinessSchema(client,plan);
 db=createDb(url);
 const running=businessServer(db,plan,admin,link,key);
 server=running.server;let base=await listen(server);
 assert.deepEqual(await (await fetch(base+'/api/v1/commissioning')).json(),running.proof);
 const create={instanceId:'npp-a',inventory,verificationRef:'fixture-verified',logoKey:null,contact:null};
 for(const [path,body] of [['/admin/v1/create',create],['/v1/connector/enroll',{}],['/internal/v1/resolve',{code:'FIXTURE',protocolVersion:1}]]){
  const r=await post(base,path,body);assert.equal(r.status,401);await r.arrayBuffer();
 }
 const r=await post(base,'/admin/v1/create',create,'fixture-session');
 assert.equal(r.status,200);const record=await r.json();
 assert.equal(record.route.state,'PENDING');assert.equal(record.actualPaused,true);
 assert.equal(record.route.link,link+'/npp/'+record.route.code);
 assert.equal((await post(base,'/internal/v1/resolve',{code:record.route.code,protocolVersion:1},key)).status,404);
 assert.equal((await post(base,'/internal/v1/resolve',{code:record.route.code,protocolVersion:1},newSecret())).status,401);
 // Real isolated resolver calls the same protected internal lookup. Pending
 // routes remain unavailable, and no admin endpoint exists on the resolver.
 resolver=resolverService('https://control.example.com',key,(u,opts)=>fetch(base+new URL(u).pathname,opts));
 const publicBase=await listen(resolver);
 const page=await fetch(publicBase+'/npp/'+record.route.code,{headers:{'Sec-Fetch-Site':'cross-site'}});
 assert.equal(page.status,200);
 assert.match(page.headers.get('content-type'),/^text\/html/);
 const html=await page.text();
 assert.ok(html.includes(record.route.code)&&html.includes('id=vn.fbmn.order'));
 assert.ok(!html.includes(key)&&!html.includes(record.instanceId??'never-match-fixture'));
 assert.notEqual((await fetch(publicBase+'/.well-known/assetlinks.json')).status,200);
 assert.notEqual((await fetch(publicBase+'/npp/'+record.route.code+'?next=https://evil.invalid')).status,200);
 const browser=await fetch(publicBase+'/api/v1/resolve',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.invalid'},body:JSON.stringify({code:record.route.code,protocolVersion:1})});
 assert.equal(browser.status,403);
 const {invitationPage}=require('./resolver/resolver.js');
 const association=JSON.parse(invitationPage('/.well-known/assetlinks.json','ab'.repeat(32)).body);
 assert.deepEqual(association[0].target,{namespace:'android_app',package_name:'vn.fbmn.order',sha256_cert_fingerprints:[Array(32).fill('AB').join(':')]});
 assert.equal((await post(publicBase,'/api/v1/resolve',{code:record.route.code,protocolVersion:1})).status,404);
 assert.equal((await post(publicBase,'/admin/v1/list',{query:'',offset:0})).status,404);
 // Exhaust public invitation quota on the same connection address without
 // consuming native lookup capacity (including shared NAT/ingress).
 let throttled=false;
 for(let i=0;i<61;i++){
  const flooded=await fetch(publicBase+'/npp/'+record.route.code,{headers:{'Sec-Fetch-Site':'cross-site'}});
  assert.ok([200,429].includes(flooded.status));throttled ||= flooded.status===429;
  await flooded.arrayBuffer();
 }
 assert.equal(throttled,true);
 const native=await post(publicBase,'/api/v1/resolve',{code:record.route.code,protocolVersion:1});
 assert.equal(native.status,404);await native.arrayBuffer();
 await close(resolver);resolver=undefined;
 await close(server);server=undefined;await db.$disconnect();db=undefined;
 // The same startup check must accept the populated registry, without
 // re-running schema creation or dropping any records.
 await assert.rejects(()=>inspectFresh(client,plan));
 await verifyBusinessSchema(client,plan);
 // Recover using the same packaged auth-only entrypoint helpers and the
 // current populated database, not a pre-activation empty snapshot.
 const snapshot=async()=>Promise.all(plan.schema.filter(x=>x.type==='table').map(async x=>({
  name:x.name,rows:(await client.execute('SELECT * FROM "'+x.name+'" ORDER BY rowid')).rows
 })));
 const before=await snapshot();
 await verifyControlSchema(client,plan);
 db=createDb(url);
 const noLink=readonlyControlServer(db,plan,admin,undefined);
 await assert.rejects(()=>noLink.check(),/configured link origin/);
 const recovery=readonlyControlServer(db,plan,admin,readonlyControlConfig(readonlyEnv,plan).linkOrigin);
 await recovery.check();server=recovery.server;base=await listen(server);
 assert.deepEqual(await (await fetch(base+'/api/v1/commissioning')).json(),recovery.proof);
 assert.equal(recovery.proof.businessEnabled,false);
 assert.equal((await fetch(base+'/readyz')).status,200);
 const list=await post(base,'/admin/v1/list',{query:'',offset:0},'fixture-session');
 assert.equal(list.status,200);assert.equal((await list.json()).total,1);
 const detail=await post(base,'/admin/v1/detail',{instanceId:'npp-a'},'fixture-session');
 assert.equal(detail.status,200);const saved=await detail.json();
 assert.equal(saved.routes[0].code,record.route.code);
 assert.equal(saved.routes[0].link,record.route.link);
 assert.equal(saved.routes[0].state,'PENDING');
 const unauth=await post(base,'/admin/v1/detail',{instanceId:'npp-a'});
 assert.equal(unauth.status,401);await unauth.arrayBuffer();
 for(const [path,body,token] of [
  ['/admin/v1/create',{...create,instanceId:'npp-b'},'fixture-session'],
  ...['pair','command','route','onboarding','export','attest-initial-owner'].map(action=>['/admin/v1/'+action,{instanceId:'npp-a'},'fixture-session']),
  ...['enroll','confirm','heartbeat','poll','ack'].map(action=>['/v1/connector/'+action,{},key]),
  ['/internal/v1/resolve',{code:record.route.code,protocolVersion:1},key],
  ['/api/v1/auth/sign-up',{},undefined]
 ]){
  const blocked=await post(base,path,body,token);assert.equal(blocked.status,503,path);await blocked.arrayBuffer();
 }
 assert.deepEqual(await snapshot(),before);
 await close(server);server=undefined;await db.$disconnect();db=undefined;
 // Forward return to business also uses the same schema, data and link.
 await verifyBusinessSchema(client,plan);
 db=createDb(url);server=businessServer(db,plan,admin,link,key).server;base=await listen(server);
 assert.equal((await fetch(base+'/readyz')).status,200);
 const listed=await post(base,'/admin/v1/list',{query:'',offset:0},'fixture-session');
 assert.equal(listed.status,200);assert.equal((await listed.json()).total,1);
 assert.deepEqual(await snapshot(),before);
 console.log('FBMN Control business candidate: existing-schema restart, scoped resolver, pending route and auth-only forward recovery PASS');
}finally{await close(resolver);await close(server);await db?.$disconnect();client.close();rmSync(dir,{recursive:true,force:true});}
