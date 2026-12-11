import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createClient} from '@libsql/client';
import {relayConfig} from './config.mjs';
import {ensureRelaySchema,relayRuntime,startDrainer} from './runtime.mjs';
const require=createRequire(import.meta.url);
const {newSecret,digest}=require('./validation.js');
const wrap=newSecret(),token=newSecret();
const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const account={type:'service_account',project_id:'fbmn-order',client_email:'fixture@fbmn-order.iam.gserviceaccount.com',private_key:privateKey.export({type:'pkcs8',format:'pem'})};
const env={FBMN_RELAY_DB_URL:'libsql://fbmn-relay-milktea.aws-ap-southeast-1.turso.io',FBMN_RELAY_DB_AUTH_TOKEN:'fixture-db-only',
 FBMN_RELAY_WRAP_KEY:wrap,FBMN_RELAY_SCOPES_JSON:JSON.stringify([{instanceId:'fbmn-order',credentialHash:digest(token)}]),FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT:JSON.stringify(account)};
const config=relayConfig(env);
assert.equal(config.wrapKey.toString('base64url'),wrap);
for(const extra of [{FBMN_RELAY_DB_URL:'libsql://fbmn-control-milktea.aws-ap-southeast-1.turso.io'},{FBMN_RELAY_DB_URL:'file:fixture.db'},
 {DATABASE_URL:'fixture'},{TURSO_AUTH_TOKEN:'fixture'},{FBMN_CONTROL_SUPER_ADMINS_JSON:'fixture'},{FBMN_RESOLVER_LOOKUP_KEY:'fixture'},
 {FBMN_ADMIN_FCM_SERVICE_ACCOUNT:'fixture'},{FBMN_CUSTOMER_RELAY_TOKEN:'fixture'},
 {FBMN_RELAY_SCOPES_JSON:JSON.stringify([{instanceId:'fbmn-order',credentialHash:digest(wrap)}])},
 {FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT:JSON.stringify({...account,project_id:'fbmn-sales'})}]){
 assert.throws(()=>relayConfig({...env,...extra}));
}
assert.equal(existsSync(new URL('./node_modules/@prisma',import.meta.url)),false);
const dir=mkdtempSync(join(tmpdir(),'fbmn-relay-runtime-')),url='file:'+join(dir,'relay.db');
let db=createClient({url}),server,drain;
try{
 await ensureRelaySchema(db);
 const runtime=relayRuntime(db,{...config,sender:async()=>{throw Error('unexpected FCM send in smoke');}});
 await runtime.ready();
 server=runtime.server;
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const base='http://127.0.0.1:'+server.address().port;
 assert.deepEqual(await (await fetch(base+'/readyz')).json(),{status:'ready'});
 const post=(path,body,bearer)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(bearer?{Authorization:'Bearer '+bearer}:{})},body:JSON.stringify(body)});
 assert.equal((await post('/admin/v1/list',{},token)).status,404);
 assert.equal((await post('/v1/relay/enqueue',{})).status,401);
 const req={instanceId:'other-npp',requestId:'fixture',issuedAt:new Date().toISOString(),userId:'fixture',installationId:'a'.repeat(64),bindingRevision:1,deliveryId:'fixture'};
 assert.equal((await post('/v1/relay/enqueue',req,token)).status,401);
 drain=startDrainer(runtime.relay,{delay:5,workDelay:1});await drain.stop();drain=undefined;
 await new Promise(resolve=>server.close(resolve));server=undefined;
 await db.execute({sql:'INSERT INTO relay_request(instance_id,request_id,expires_at) VALUES(?,?,?)',args:['fbmn-order','saved',Date.now()+60000]});
 db.close();db=createClient({url});
 await ensureRelaySchema(db);
 assert.equal((await db.execute("SELECT request_id FROM relay_request")).rows[0].request_id,'saved');
 await db.execute('CREATE TABLE unexpected(id TEXT)');
 await assert.rejects(()=>ensureRelaySchema(db),/relay_schema_refused/);
 const foreign=createClient({url:'file:'+join(dir,'foreign.db')});
 try{await foreign.execute('CREATE TABLE Instance(id TEXT)');await assert.rejects(()=>ensureRelaySchema(foreign));assert.equal((await foreign.execute("SELECT name FROM sqlite_schema WHERE type='table'")).rows.length,1);}finally{foreign.close();}
 console.log('FBMN standalone Relay: exact schema, durable restart, isolated dependencies, scoped HTTP, Customer Firebase config and drainer PASS');
}finally{await drain?.stop();if(server?.listening)await new Promise(resolve=>server.close(resolve));db.close();rmSync(dir,{recursive:true,force:true});}
