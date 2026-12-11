import {createRequire} from 'node:module';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {createClient} from '@libsql/client';
import {initializeFresh,inspectFresh} from './first-schema-core.mjs';
const require=createRequire(import.meta.url);
const plan=JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8'));
const dir=mkdtempSync(join(tmpdir(),'fbmn-api-smoke-'));
const url='file:'+join(dir,'fixture.db');
const local=createClient({url});
let db,server;
try{
 await initializeFresh(local,plan);
 const {createDb}=require('./dist/src/db.js');
 const {commissioningServer}=require('./dist/src/commissioning.js');
 db=createDb(plan.instance==='fbmn-control'?url:{port:8080,url});
 const proof={status:'ready',instance:plan.instance,sourceSha:plan.sourceSha,schemaSha256:plan.sha256,businessEnabled:false};
 const running=commissioningServer(db,proof);
 server=running.server;
 await running.check();
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const base='http://127.0.0.1:'+server.address().port;
 const get=async path=>fetch(base+path,{redirect:'error',signal:AbortSignal.timeout(5000)});
 assert.deepEqual(await (await get('/api/v1/commissioning')).json(),proof);
 assert.equal((await get('/readyz')).status,200);
 for(const path of ['/admin/v1/create','/admin/v1/sign-in','/v1/connector/enroll','/internal/v1/resolve','/api/v1/auth/sign-up']){
  const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(r.status,503);
  assert.equal(r.headers.get('set-cookie'),null);
 }
 assert.equal(await inspectFresh(local,plan),'INITIALIZED');
 console.log('FBMN actual Bun/Prisma HTTP artifact: local readiness and locked routes PASS');
}finally{
 if(server?.listening)await new Promise(resolve=>server.close(resolve));
 await db?.$disconnect();local.close();rmSync(dir,{recursive:true,force:true});
}
