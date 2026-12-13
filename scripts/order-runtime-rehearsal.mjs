// Exercise the actual Order modules, generated Prisma client, schema and HTTP
// server. Only the two DB factories are redirected to a disposable local DB.
// No provider credential is present and all non-loopback fetches are blocked.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,copyFileSync,cpSync,mkdirSync,mkdtempSync,rmSync,symlinkSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn,spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {makeHandoffProof,launcher} from './order-handoff-boot.mjs';
import {initializeFresh} from './first-schema-core.mjs';
const pins=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
const app=resolve(process.argv[2]);
const plan=JSON.parse(readFileSync(process.argv[3],'utf8'));
assert.equal(plan.sourceSha,pins.sourceSha);
assert.equal(plan.instance,'fbmn-order');
assert.equal(plan.sha256,pins.schema);
const require=createRequire(join(app,'package.json'));
const {createClient}=require('@libsql/client');
const dir=mkdtempSync(join(tmpdir(),'fbmn-real-order-'));
const local='file:'+join(dir,'local.db');
let child;
try{
 mkdirSync(join(dir,'dist'));
 cpSync(join(app,'dist/src'),join(dir,'dist/src'),{recursive:true});
 copyFileSync(join(app,'dist/instance.public.json'),join(dir,'dist/instance.public.json'));
 symlinkSync(join(app,'node_modules'),join(dir,'node_modules'),'dir');
 for(const file of ['order-runtime-boot.mjs','order-recovery.mjs','order-business.mjs'])copyFileSync(join(app,'scripts',file),join(dir,file));
 copyFileSync(new URL('./first-schema-core.mjs',import.meta.url),join(dir,'first-schema-core.mjs'));
 copyFileSync(new URL('./order-handoff-boot.mjs',import.meta.url),join(dir,'order-handoff-boot.mjs'));
 writeFileSync(join(dir,'package.json'),'{"private":true,"type":"commonjs"}\n');
 writeFileSync(join(dir,'plan.json'),JSON.stringify(plan));
 writeFileSync(join(dir,'index.js'),launcher);
 const db=createClient({url:local});
 try{await initializeFresh(db,plan);}finally{db.close();}
 // Exercise the actual former configuration rejection with conflicting
 // redundant inputs. These are disposable local fixtures, not provider values.
 const env={PATH:process.env.PATH,HOME:dir,NODE_ENV:'production',PORT:'3000',NEON_AUTH_BASE_URL:pins.neon+'/',
  DATABASE_URL:pins.database,TURSO_AUTH_TOKEN:'local-fixture-not-a-provider-token',
  FBMN_PRODUCTION_ENABLED:'true',FBMN_EXPECTED_TURSO_URL:pins.database,
  FBMN_EXPECTED_NEON_AUTH_URL:pins.neon,FBMN_EXPECTED_AUTH_ORIGIN:pins.pages,
  FBMN_EXPECTED_IMAGE_ORIGIN:pins.image,FBMN_CONTROL_ORIGIN:pins.control,
  FBMN_CUSTOMER_RELAY_ORIGIN:pins.relay,FBMN_CUSTOMER_RELAY_TOKEN:randomBytes(32).toString('base64url'),
  FBMN_CONTROL_WRAP_KEY:randomBytes(32).toString('base64url'),FBMN_WEB_PUSH_EDGE_KEY:randomBytes(32).toString('hex'),
  FBMN_WEB_PUSH_VAPID_JWK:JSON.stringify(generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'jwk'}))};
 writeFileSync(join(dir,'order-handoff-proof.json'),JSON.stringify(makeHandoffProof('recovery',pins.sourceSha,env)));
 // Fail any unintended production I/O. These test-only hooks are never packed
 // into a deployment and do not weaken the real production target checks.
 const preload=`import assert from 'node:assert/strict';
import {mock} from 'bun:test';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const require=createRequire(import.meta.url);
const {createClient}=require('@libsql/client');
const actualDb=require('./dist/src/db.js').createDb;
const target=${JSON.stringify(pins.database)};
const local=${JSON.stringify(local)};
const valid=c=>{assert.equal(c.url,target);assert.equal(c.authToken,'local-fixture-not-a-provider-token');};
mock.module('@libsql/client/web',()=>({createClient(c){valid(c);console.log('FIXTURE_SCHEMA_CLIENT');return createClient({url:local});}}));
mock.module(resolve('./dist/src/db.js'),()=>({createDb(c){valid(c);console.log('FIXTURE_PRISMA_CLIENT');return actualDb({port:c.port,url:local});}}));
globalThis.fetch=async()=>{throw Error('NONLOCAL_FETCH_FORBIDDEN');};
`;
 writeFileSync(join(dir,'fixture-preload.mjs'),preload);
 const imported=spawnSync('bun',['--eval','await import("./order-runtime-boot.mjs"); console.log("ORDER_RUNTIME_IMPORT_OK")'],
  {cwd:dir,env:{PATH:process.env.PATH,HOME:dir},encoding:'utf8',timeout:15000,maxBuffer:65536});
 assert.equal(imported.status,0,imported.stderr);
 assert.match(imported.stdout,/ORDER_RUNTIME_IMPORT_OK/);
 console.log('Actual Order runtime dependency graph imports successfully under Bun');
 let stdout='',stderr='';
 child=spawn('bun',['--preload','./fixture-preload.mjs','./index.js'],{cwd:dir,env,stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',b=>{stdout+=b;});child.stderr.on('data',b=>{stderr+=b;});
 child.on('error',e=>{stderr+='SPAWN_ERROR '+e.message;});
 const until=Date.now()+20000;
 let ready=false;
 while(Date.now()<until&&child.exitCode===null){
  try{
   const r=await fetch('http://127.0.0.1:8080/readyz',{signal:AbortSignal.timeout(500)});
   if(r.status===200&&(await r.json()).status==='ready'){ready=true;break;}
  }catch{}
  await new Promise(r=>setTimeout(r,100));
 }
 assert.ok(ready,'Real Order entrypoint did not bind HTTP. stdout='+stdout+' stderr='+stderr+' exit='+child.exitCode);
 // HTTP readiness and the child's stdout pipe are delivered independently.
 // Require the real recovery marker too, without racing the final log flush.
 while(!stdout.includes('FBMN_ORDER_RECOVERY_READY')&&Date.now()<until&&child.exitCode===null){
  await new Promise(r=>setTimeout(r,50));
 }
 assert.match(stdout,/FBMN_ORDER_BOOT_STARTED/);
 assert.match(stdout,/FBMN_ORDER_CONFIGURATION_VERIFIED/);
 assert.match(stdout,/FBMN_ORDER_LAUNCH_PORT_NORMALIZED/);
 assert.match(stdout,/FBMN_ORDER_LAUNCH_NEON_NORMALIZED/);
 assert.match(stdout,/FIXTURE_SCHEMA_CLIENT/);
 assert.match(stdout,/FIXTURE_PRISMA_CLIENT/);
 assert.match(stdout,/FBMN_ORDER_RECOVERY_READY/);
 const response=await fetch('http://127.0.0.1:8080/api/v1/commissioning');
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{status:'ready',instance:'fbmn-order',sourceSha:pins.sourceSha,schemaSha256:pins.schema,businessEnabled:false});
 for(const route of ['/api/v1/auth/admin-login','/api/v1/me/orders']){
  const r=await fetch('http://127.0.0.1:8080'+route,{method:'POST',body:'{}',headers:{'Content-Type':'application/json'}});
  assert.equal(r.status,503);assert.equal(r.headers.get('set-cookie'),null);await r.arrayBuffer();
 }
 console.log('Actual Order launcher, production validation, generated Prisma, schema and locked HTTP recovery PASS (local DB transport only)');
}finally{
 if(child&&child.exitCode===null){child.kill('SIGTERM');await Promise.race([new Promise(r=>child.once('exit',r)),new Promise(r=>setTimeout(r,3000))]);if(child.exitCode===null)child.kill('SIGKILL');}
 rmSync(dir,{recursive:true,force:true});
}
