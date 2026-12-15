import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {directoryReceipt,verifyDatabase,compareRows,waitDirectory,probeBudget,probeDirectory,proveReaderScope,isReaderWriteDenied} from './resolver-directory-rollout.mjs';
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

test('shared rolling probe budget and bounded sampling preserve the public quota',async()=>{
 let now=0;const sent=[],pauses=[];
 const request=probeBudget({clock:()=>now,wait:async ms=>{now+=ms;pauses.push(ms);},request:async(base,path,opts)=>{
  sent.push(now);
  if(path==='/health')return {status:200,value:{directory:'independent'}};
  const code=opts.body.code;
  if(code.startsWith('ACTIVE'))return {status:200,value:{route:{code,expiresAt:new Date(Date.now()+60000).toISOString()}}};
  return {status:404};
 }});
 const proof={codes:Array.from({length:1000},(_,i)=>({code:'ACTIVE'+i})),denied:Array.from({length:1000},(_,i)=>'DENIED'+i)};
 await probeDirectory('https://candidate.example.com',proof,{independent:true,request});
 await probeDirectory('https://stable.example.com',proof,{independent:true,request});
 assert.equal(sent.length,44);
 assert.deepEqual(pauses,[61000]);
 assert.ok(sent.every(t=>sent.filter(v=>v<=t&&v>t-61000).length<=30));
});
test('429 retries only the throttled request after a full window',async()=>{
 let now=0,n=0;const times=[];
 const request=probeBudget({clock:()=>now,wait:async ms=>{now+=ms;},request:async()=>{times.push(now);return {status:++n===1?429:404};}});
 assert.equal((await request('https://example.com','/api/v1/resolve',{})).status,404);
 assert.deepEqual(times,[0,61000]);
});

test('reader scope recognizes explicit libSQL permission denials, not unrelated failures',()=>{
 for(const error of [{code:'SQLITE_PERM'},{code:'SQLITE_AUTH'},{code:'SQLITE_READONLY'},{code:'FORBIDDEN'},{code:'UNKNOWN',message:"Authorization forbidden: Current session doesn't not have Write permission to namespace example"},{code:'UNKNOWN',message:'Not authorized to execute query: UPDATE'}])
  assert.equal(isReaderWriteDenied(error),true);
 for(const error of [{code:'SQLITE_BUSY'},{code:'SQLITE_ERROR',message:'no such table'},{code:'TIMEOUT',message:'request timeout'},{code:'BLOCKED',message:'server busy'},{code:'HTTP_401',message:'token expired'}])
  assert.equal(isReaderWriteDenied(error),false);
});
test('scope proof refuses successful reader write, unknown errors, writer failures and failed readback',async()=>{
 const checks=[],writer={execute:async sql=>{assert.match(sql,/WHERE 0$/);}},verify=async client=>{checks.push(client);};
 const reader={execute:async()=>{throw Object.assign(Error('permission denied'),{code:'SQLITE_PERM'});}};
 await proveReaderScope(writer,reader,verify);
 assert.deepEqual(checks,[writer,reader,reader]);
 await assert.rejects(proveReaderScope(writer,{execute:async()=>{}},verify),/scope_write_allowed/);
 await assert.rejects(proveReaderScope(writer,{execute:async()=>{throw Error('timeout');}},verify),/scope_unclassified_denial/);
 await assert.rejects(proveReaderScope({execute:async()=>{throw Error('writer failed');}},reader,verify),/writer failed/);
 let n=0;await assert.rejects(proveReaderScope(writer,reader,async()=>{if(++n===3)throw Error('readback failed');}),/readback failed/);
});
