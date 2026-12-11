import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createClient} from '@libsql/client';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registryPlan} from './first-schema-registry.mjs';
import {initializeFresh,inspectFresh,inspectRegistrySchema,runtimeConfig,healthResponse,targets} from './first-schema-core.mjs';
import {context} from './prisma-inventory.mjs';
const plan=registryPlan('a'.repeat(40));
test('Control empty-only transactional bootstrap, exact receipts, no registry data or repeat writes',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'fbmn-first-schema-'));
 const db=createClient({url:'file:'+join(tmp,'control.db')});
 try{
  assert.equal(await inspectFresh(db,plan),'EMPTY');
  assert.equal((await initializeFresh(db,plan)).initialized,true);
  assert.equal((await initializeFresh(db,plan)).initialized,false);
  assert.equal(await inspectFresh(db,plan),'INITIALIZED');
  assert.equal(Number((await db.execute('SELECT count(*) AS n FROM "Instance"')).rows[0].n),0);
  await db.execute("INSERT INTO Audit(id,instanceId,actor,kind,detail) VALUES ('id','npp','operator','fixture','{}')");
  await assert.rejects(()=>initializeFresh(db,plan),/first_schema_refused/);
  assert.equal(await inspectRegistrySchema(db,plan),'INITIALIZED');
  assert.equal(Number((await db.execute('SELECT count(*) AS n FROM Audit')).rows[0].n),1);
  await db.execute({sql:'UPDATE fbmn_schema_receipts SET sha256 = ?',args:['0'.repeat(64)]});
  await assert.rejects(()=>inspectRegistrySchema(db,plan),/first_schema_refused/);
 }finally{db.close();rmSync(tmp,{recursive:true,force:true});}
});
test('unexpected schema or internal-only objects stop without DDL',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'fbmn-first-schema-'));
 const db=createClient({url:'file:'+join(tmp,'bad.db')});
 try{
  await db.execute('CREATE TABLE obsolete (id INTEGER PRIMARY KEY AUTOINCREMENT)');
  await db.execute('INSERT INTO obsolete DEFAULT VALUES');await db.execute('DROP TABLE obsolete');
  await assert.rejects(()=>initializeFresh(db,plan));
  assert.deepEqual((await db.execute('SELECT name FROM sqlite_schema ORDER BY name')).rows.map(x=>x.name),['sqlite_sequence']);
 }finally{db.close();rmSync(tmp,{recursive:true,force:true});}
});
test('runtime cannot select another target or mutate through HTTP',async()=>{
 assert.deepEqual(runtimeConfig({DATABASE_URL:targets['fbmn-control'],TURSO_AUTH_TOKEN:'fixture'},plan),{url:targets['fbmn-control'],authToken:'fixture'});
 for(const e of [{DATABASE_URL:targets['fbmn-order'],TURSO_AUTH_TOKEN:'fixture'},{DATABASE_URL:targets['fbmn-control']},{DATABASE_URL:targets['fbmn-control'],TURSO_DATABASE_URL:targets['fbmn-order'],TURSO_AUTH_TOKEN:'fixture'}])assert.throws(()=>runtimeConfig(e,plan));
 assert.equal(healthResponse('POST','/healthz',{}).status,404);
 assert.equal(healthResponse('GET','/healthz',null).status,503);
 assert.equal(healthResponse('GET','/admin',{}).status,404);
});
test('bootstrap command is independent of inspection, exact owner and first attempt',()=>{
 const env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',GITHUB_REPOSITORY_OWNER_ID:'301684921',GITHUB_ACTOR_ID:'301684921',GITHUB_EVENT_NAME:'issue_comment',GITHUB_REF:'refs/heads/main',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ATTEMPT:'1'};
 const user={id:301684921,type:'User'},event={action:'created',repository:{id:1489891113,full_name:env.GITHUB_REPOSITORY,default_branch:'main'},issue:{number:13},sender:user,comment:{user,body:'/turso bootstrap '+env.GITHUB_SHA}};
 assert.equal(context(env,event,'bootstrap-db'),'fbmn-control');
 assert.throws(()=>context(env,event,'prepare-service'));
 assert.throws(()=>context({...env,GITHUB_RUN_ATTEMPT:'2'},event,'bootstrap-db'));
 assert.throws(()=>context({...env,GITHUB_ACTOR_ID:'2'},event,'bootstrap-db'));
});
