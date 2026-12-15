import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {directoryReceipt,verifyDatabase,compareRows,waitDirectory} from './resolver-directory-rollout.mjs';
const sha='a'.repeat(40),old='cpv_previous',candidate='cpv_candidate';
test('directory rollout resumes only an exact retained candidate and preserves completed successor',()=>{
 const first=directoryReceipt(null,sha,old),next={...first,resolverCandidate:candidate};
 assert.deepEqual(directoryReceipt(next,sha,old),next);
 assert.throws(()=>directoryReceipt(next,'b'.repeat(40),old));
 assert.throws(()=>directoryReceipt({...next,resolverCandidate:old},sha,old));
 assert.throws(()=>directoryReceipt({...next,databaseId:'other'},sha,old));
 assert.deepEqual(directoryReceipt({...next,completed:true},'b'.repeat(40),old),{...next,completed:true});
});
test('exact dedicated protected Turso identity is mandatory',()=>{
 const d={Name:'fbmn-resolver',DbId:'db',Hostname:'fbmn-resolver-milktea.aws-ap-southeast-1.turso.io',group:'default',primaryRegion:'aws-ap-southeast-1',delete_protection:true,parent:null};
 const check=value=>verifyDatabase({database:value},d.Name,d.DbId,'libsql://'+d.Hostname);
 assert.doesNotThrow(()=>check(d));
 assert.throws(()=>check({...d,delete_protection:false}));
 assert.throws(()=>check({...d,DbId:'other'}));
 assert.throws(()=>check({...d,parent:{name:'fbmn-control'}}));
});
test('cutover checks exact active metadata, owner binding, paused route and orphan denial',()=>{
 const metadata={displayName:'NPP A',apiOrigin:'https://a.example.com',neonAuthUrl:'https://auth.example.com/auth/',imageOrigin:'https://image.example.com'};
 const row={id:'npp-a',expectedJson:JSON.stringify(metadata),logoKey:null,ownerJson:JSON.stringify({id:'owner-a',active:true}),pendingOwnerJson:null,enrolledAt:'2026-12-15',lastHeartbeat:'2026-12-15',actualPaused:0,desiredPaused:0,cursor:2,heartbeatCursor:2,code:'AAA',revision:1,state:'ACTIVE',pending:0};
 const route={status:'active',instanceId:'npp-a',code:'AAA',name:'NPP A',apiOrigin:metadata.apiOrigin,authOrigin:'https://auth.example.com',authIssuer:'https://auth.example.com/auth',imageOrigin:metadata.imageOrigin,revision:1,protocolVersion:1,apiVersion:1};
 const d={instance_id:row.id,fenced:0,route_code:row.code,route_revision:1,route_state:'ACTIVE',route_json:JSON.stringify(route),owner_key:createHash('sha256').update(JSON.stringify([row.id,'owner-a'])).digest('hex')};
 const other={...row,id:'npp-b',code:'BBB',actualPaused:1};
 const denied={...d,instance_id:other.id,route_code:'BBB',route_json:null,owner_key:null};
 assert.deepEqual(compareRows([row,other],[d,denied],[{code:'OLD'}]),{codes:[route],denied:['BBB','OLD'],instances:2});
 for(const changed of [{...d,fenced:1},{...d,owner_key:'x'},{...d,route_revision:2},{...d,route_json:JSON.stringify({...route,apiOrigin:'https://other.example.com'})}])
  assert.throws(()=>compareRows([row],[changed],[]));
 assert.throws(()=>compareRows([row],[d,denied],[]));
 assert.throws(()=>compareRows([row,other],[d,{...denied,route_json:d.route_json,owner_key:d.owner_key}],[]));
});
test('directory proof retries boundedly, never accepts a permanent mismatch',async()=>{
 let n=0;assert.equal(await waitDirectory(async()=>{if(++n<2)throw Error('mismatch');return true;},3,async()=>{}),true);
 await assert.rejects(waitDirectory(async()=>{throw Error('mismatch');},2,async()=>{}),/mismatch/);
});
