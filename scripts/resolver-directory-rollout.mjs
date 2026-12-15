// One-time extension of the existing protected Control production rollout.
// Existing platform authorization provisions only the two scoped DB tokens.
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {writeFileSync} from 'node:fs';
import {directoryUrl,directoryKeys,directoryProof,tokenOk} from './resolver-directory-proof.mjs';
import {rows} from './prisma-inventory.mjs';
import {verifyLiveApiService} from './production-api-service.mjs';
import {stopOwnedVersion} from './first-schema-cleanup.mjs';
import {requestStatus} from './control-activate.mjs';
export const receiptName='FBMN_RESOLVER_DIRECTORY_ROLLOUT_RECEIPT';
const envName='fbmn-instance-production',repo='milktea-cus/FBMN-Control';
const databaseId='01a27932-8301-71e8-bae2-18af25e0ad73';
const registryId='01a25b13-b001-7db0-97d6-ee9d8a401bbb';
const registryUrl='libsql://fbmn-control-milktea.aws-ap-southeast-1.turso.io';
const turso='https://api.turso.tech/v1/organizations/milktea';
const secretsApi='https://api.github.com/repos/'+repo+'/environments/'+envName+'/secrets';
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const version=v=>typeof v==='string'&&/^cpv_[a-z0-9]+$/.test(v);
const need=(ok,why='rollout_directory_contract')=>{if(!ok)throw Error(why);};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const canonical=v=>typeof v==='string'?v.replace(/^proj_/,''):null;
export function directoryReceipt(raw,source,previous){
 need(sha(source)&&version(previous));
 if(raw===null)return {schemaVersion:1,databaseId,sourceSha:source,previousVersion:previous,resolverCandidate:null,completed:false};
 need(raw&&Object.keys(raw).sort().join(',')==='completed,databaseId,previousVersion,resolverCandidate,schemaVersion,sourceSha'&&raw.schemaVersion===1&&raw.databaseId===databaseId&&sha(raw.sourceSha)&&raw.previousVersion===previous&&version(raw.resolverCandidate)&&raw.resolverCandidate!==previous&&typeof raw.completed==='boolean','rollout_directory_receipt');
 need(raw.completed||raw.sourceSha===source,'rollout_directory_incomplete');
 return raw;
}
async function json(url,token,method='GET',body){
 need(tokenOk(token),'rollout_directory_credentials');
 const r=await fetch(url,{method,redirect:'error',signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 if(!r.ok){await r.body?.cancel().catch(()=>{});throw Error('rollout_directory_provider');}
 return r.json();
}
export function verifyDatabase(info,name,id,url){
 const d=info?.database;
 need(d&&d.Name===name&&d.DbId===id&&d.Hostname===new URL(url).hostname&&d.group==='default'&&d.primaryRegion==='aws-ap-southeast-1','rollout_directory_database');
 if(name==='fbmn-resolver')need(d.delete_protection===true&&!d.parent&&!d.block_reads&&!d.block_writes,'rollout_directory_database');
}
async function mint(env,name,permission,expiry){
 need(['fbmn-resolver','fbmn-control'].includes(name)&&['read-only','full-access'].includes(permission)&&(name!=='fbmn-control'||permission==='read-only'&&expiry==='1h'));
 const t=await json(turso+'/databases/'+name+'/auth/tokens?authorization='+permission+(expiry?'&expiration='+expiry:''),env.FBMN_TURSO_PLATFORM_TOKEN,'POST',{});
 need(tokenOk(t.jwt),'rollout_directory_credentials');return t.jwt;
}
async function secretNames(env){
 const x=await json(secretsApi+'?per_page=100',env.FBMN_GITHUB_CONFIG_TOKEN);
 need(Array.isArray(x.secrets)&&x.total_count===x.secrets.length,'rollout_directory_secrets');
 return new Set(x.secrets.map(s=>s.name));
}
async function retainToken(env,temp,name,permission,existingVars,recheck){
 const names=await secretNames(env);
 if(names.has(name)){need(tokenOk(env[name]),'rollout_directory_secret_missing');return env[name];}
 // Never adopt an unknown existing runtime token.
 need(!env[name]&&!existingVars.includes('FBMN_RESOLVER_DB_AUTH_TOKEN'),'rollout_directory_secret_conflict');
 await recheck();
 const token=await mint(env,'fbmn-resolver',permission);
 need(!(await secretNames(env)).has(name),'rollout_directory_secret_conflict');
 const w=spawnSync('gh',['secret','set',name,'--repo',repo,'--env',envName],{cwd:temp,env:{PATH:env.PATH,HOME:join(temp,'home'),GH_TOKEN:env.FBMN_GITHUB_CONFIG_TOKEN,GH_HOST:'github.com'},input:token,encoding:'utf8',timeout:30000,maxBuffer:65536});
 need(w.status===0&&(await secretNames(env)).has(name),'rollout_directory_secret_write');
 env[name]=token;return token;
}
export function variableNames(raw,role){
 const names=rows(raw,'variables').map(v=>v.name??v.key);
 need(names.every(n=>typeof n==='string')&&new Set(names).size===names.length,'rollout_directory_variables');
 if(role==='reader'){
  const allowed=['FBMN_RESOLVER_LOOKUP_KEY','FBMN_CUSTOMER_PLAY_SIGNER_SHA256',...directoryKeys];
  need(names.includes('FBMN_RESOLVER_LOOKUP_KEY')&&names.every(k=>allowed.includes(k)),'rollout_directory_variables');
 }
 return names;
}
// A successful write statement with the reader must never count as proof.
// libSQL can report authorization failures as SQLITE_PERM, a Forbidden error,
// or an explicit lack of write permission (rather than SQLITE_AUTH).
export function isReaderWriteDenied(error){
 const code=String(error?.code??'').toUpperCase();
 const message=String(error?.message??'');
 return /^(?:SQLITE_AUTH|SQLITE_READONLY(?:_[A-Z]+)?|SQLITE_PERM|AUTHORIZATION_DENIED|NOT_AUTHORIZED|PERMISSION_DENIED|FORBIDDEN)$/.test(code)||
 /not authorized to execute query|authorization forbidden|authorization denied|attempt to write a read.?only database|permission denied|(?:doesn't(?: not)?|does not|do not) have (?:write|full.?access) permission|write (?:access |operations? |statements? )?(?:is |are )?not (?:allowed|permitted)|read.?only (?:token|connection|database)/i.test(message);
}
export async function proveReaderScope(writer,reader,verify){
 await verify(writer);await verify(reader);
 const sql='UPDATE resolver_routes SET version=version WHERE 0';
 await writer.execute(sql);
 try{await reader.execute(sql);}
 catch(error){
  if(!isReaderWriteDenied(error)){
   // Only a fixed, non-secret category is logged; never dump provider errors.
   throw Error('rollout_directory_reader_scope_unclassified_denial');
  }
  await verify(reader);return;
 }
 throw Error('rollout_directory_reader_scope_write_allowed');
}
export async function prepareDirectory({env,temp,root,read,mutate,controlProject,resolver,recheck,initialCutover=true}){
 await recheck();
 verifyDatabase(await json(turso+'/databases/fbmn-resolver',env.FBMN_TURSO_PLATFORM_TOKEN),'fbmn-resolver',databaseId,directoryUrl);
 verifyDatabase(await json(turso+'/databases/fbmn-control',env.FBMN_TURSO_PLATFORM_TOKEN),'fbmn-control',registryId,registryUrl);
 const projects=rows(read(['project','list','--json'],'projects'),'projects').filter(p=>p.name==='fbmn-resolver');
 need(projects.length===1&&canonical(projects[0].id)===canonical(resolver.projectId),'rollout_directory_project');
 const project=projects[0].id,branches=rows(read(['branch','list','--project',project,'--json'],'branches'),'branches');
 need(branches.length===1&&branches[0].name==='main'&&branches[0].role==='production'&&branches[0].id===resolver.branchId,'rollout_directory_project');
 const vars=(id,role)=>variableNames(read(['project','env','list','--project',id,'--role','production','--json'],'productionVariables'),role);
 const wNames=vars(controlProject,'writer'),rNames=vars(project,'reader');
 need(rows(read(['project','env','list','--project',project,'--role','preview','--json'],'variables'),'variables').length===0,'rollout_directory_variables');
 const writer=await retainToken(env,temp,'FBMN_RESOLVER_WRITER_TOKEN','full-access',wNames,recheck);
 const reader=await retainToken(env,temp,'FBMN_RESOLVER_READER_TOKEN','read-only',rNames,recheck);
 need(writer!==reader&&writer!==env.FBMN_RESOLVER_LOOKUP_KEY&&reader!==env.FBMN_RESOLVER_LOOKUP_KEY,'rollout_directory_credentials');
 const values=token=>({FBMN_RESOLVER_DB_URL:directoryUrl,FBMN_RESOLVER_DB_AUTH_TOKEN:token});
 const appPath=join(root,'fbmn-production-api','resolver'),require=createRequire(join(appPath,'package.json'));
 const connect=require('@libsql/client/web').createClient;
 const verify=require('./resolver-directory.js').verifyDirectory;
 const open=token=>connect({url:directoryUrl,authToken:token});
 const wd=open(writer),rd=open(reader);
 try{
  await verify(wd);await verify(rd);
  await proveReaderScope(wd,rd,verify);
 }finally{wd.close();rd.close();}
 for(const [id,role,token] of [[controlProject,'writer',writer],[project,'reader',reader]]){
  await recheck();const before=vars(id,role);
  for(const [k,v] of Object.entries(values(token)))if(!before.includes(k)){
   mutate(['project','env','add',k,'--project',id,'--role','production','--json'],{[k]:v});
  }
  need(directoryKeys.every(k=>vars(id,role).includes(k)),'rollout_directory_variables');
 }
 const registryToken=initialCutover?await mint(env,'fbmn-control','read-only','1h'):null;
 if(registryToken)need(registryToken!==writer&&registryToken!==reader,'rollout_directory_credentials');
 return {project,appPath,writerProof:directoryProof('writer',values(writer)),readerProof:directoryProof('reader',values(reader)),
  async proof(){
   need(registryToken,'rollout_directory_contract');
   const db=connect({url:registryUrl,authToken:registryToken}),directory=open(reader),writerDb=open(writer);
   try{return await compareDirectory(db,directory,writerDb);}
   finally{db.close();directory.close();writerDb.close();}
  }
 };
}
// Read only the minimum Registry routing/authority fields, never credentials.
const latestSql="SELECT i.id,i.expectedJson,i.logoKey,i.ownerJson,i.pendingOwnerJson,i.enrolledAt,i.lastHeartbeat,i.actualPaused,i.desiredPaused,i.cursor,i.heartbeatCursor,r.code,r.revision,r.state,EXISTS(SELECT 1 FROM Command c WHERE c.instanceId=i.id AND c.status='PENDING') AS pending FROM Instance i LEFT JOIN RouteCode r ON r.instanceId=i.id AND r.revision=(SELECT MAX(x.revision) FROM RouteCode x WHERE x.instanceId=i.id) ORDER BY i.id LIMIT 1001";
const retiredSql="SELECT code,instanceId,revision FROM RouteCode WHERE state='REVOKED' ORDER BY code LIMIT 10001";
export function compareRows(registry,directory,retired){
 need(registry.length>0&&registry.length<=1000&&directory.length===registry.length&&retired.length<=10000,'rollout_directory_projection');
 const map=new Map(directory.map(d=>[d.instance_id,d])),codes=[],denied=[];
 for(const n of registry){
  const d=map.get(n.id),o=n.ownerJson?JSON.parse(n.ownerJson):null,p=n.pendingOwnerJson?JSON.parse(n.pendingOwnerJson):null;
  need(d&&d.fenced===0&&d.route_code===n.code&&d.route_revision===n.revision&&d.route_state===n.state,'rollout_directory_projection');
  const eligible=n.state==='ACTIVE'&&n.enrolledAt!==null&&n.lastHeartbeat!==null&&o?.active===true&&!p&&n.actualPaused===0&&n.desiredPaused===0&&n.heartbeatCursor===n.cursor&&n.pending===0;
  if(eligible){
   const m=JSON.parse(n.expectedJson),issuer=String(m.neonAuthUrl).replace(/\/$/,'');
   const route={status:'active',instanceId:n.id,code:n.code,name:m.displayName,apiOrigin:m.apiOrigin,authOrigin:new URL(issuer).origin,authIssuer:issuer,imageOrigin:m.imageOrigin,revision:n.revision,protocolVersion:1,apiVersion:1,...(n.logoKey?{logoKey:n.logoKey}:{})};
   const binding=createHash('sha256').update(JSON.stringify([n.id,o.id])).digest('hex');
   need(d.route_json&&equal(JSON.parse(d.route_json),route)&&d.owner_key===binding,'rollout_directory_projection');
   codes.push(route);
  }else{need(d.route_json===null&&d.owner_key===null,'rollout_directory_projection');denied.push(n.code);}
 }
 need(codes.length>0,'rollout_directory_no_active_route');
 return {codes,denied:[...new Set([...denied,...retired.map(x=>x.code)])],instances:registry.length};
}
async function compareDirectory(registry,directory,writer){
 const tx=await registry.transaction('read');
 try{
  const n=(await tx.execute(latestSql)).rows,retired=(await tx.execute(retiredSql)).rows;
  need(n.length<=1000&&retired.length<=10000,'rollout_directory_projection');
  // Import only pre-cutover revoked history; never overwrite a tombstone.
  for(const r of retired){
   await writer.execute({sql:'INSERT INTO resolver_retired_codes(code,instance_id,route_revision) VALUES(?,?,?) ON CONFLICT(code) DO NOTHING',args:[r.code,r.instanceId,r.revision]});
   const found=(await directory.execute({sql:'SELECT instance_id,route_revision FROM resolver_retired_codes WHERE code=?',args:[r.code]})).rows[0];
   need(found?.instance_id===r.instanceId&&found.route_revision===r.revision,'rollout_directory_history');
  }
  const snapshot=(await directory.execute('SELECT * FROM resolver_routes ORDER BY instance_id LIMIT 1001')).rows;
  const proof=compareRows(n,snapshot,retired);await tx.commit();return proof;
 }finally{tx.close();}
}
export async function waitDirectory(prove,attempts=36,wait=pause){
 for(let i=0;i<attempts;i++){try{return await prove();}catch(e){if(i===attempts-1)throw e;await wait(10000);}}
}
// Compare every row in the DB census, then exercise a bounded HTTP sample.
// Share a conservative rolling budget across Control, candidate and stable
// origins (the provider may use a shared peer). Retry only the throttled
// request, not the already completed part of the sample.
export function probeBudget({request=requestStatus,clock=Date.now,wait=pause}={}){
 const sent=[];
 return async(base,path,opts)=>{
  for(let attempt=0;attempt<2;attempt++){
   while(sent.length&&sent[0]+61000<=clock())sent.shift();
   if(sent.length>=30){
    await wait(Math.max(1,sent[0]+61000-clock()));
    while(sent.length&&sent[0]+61000<=clock())sent.shift();
   }
   need(sent.length<30,'rollout_directory_probe_budget');
   sent.push(clock());
   const x=await request(base,path,opts);
   if(x.status!==429||attempt===1)return x;
   await wait(61000);
  }
 };
}
const budget=probeBudget();
export async function probeDirectory(base,proof,{independent=false,key,request=budget}={}){
 if(independent){
  const h=await request(base,'/health');need(h.status===200&&h.value?.directory==='independent','rollout_directory_reader_mode');
 }
 const path=key?'/internal/v1/resolve':'/api/v1/resolve';
 for(const route of proof.codes.slice(0,10)){
  const x=await request(base,path,{key,body:{code:route.code,protocolVersion:1}});
  const {expiresAt,...actual}=x.value?.route??{};
  need(x.status===200&&equal(actual,route)&&Date.parse(expiresAt)>Date.now(),'rollout_directory_positive');
 }
 for(const c of [...proof.denied.filter(Boolean).slice(0,10),'NO-'+randomBytes(12).toString('hex').toUpperCase()]){
  const x=await request(base,path,{key,body:{code:c,protocolVersion:1}});
  need(x.status===404,'rollout_directory_negative');
 }
}
export async function advanceResolver({sdk,PreBuilt,resolver,prepared,raw,record,variable,recheck,checkHistory,readReceiptAfterWrite,legacyProof,source}){
 const expected={id:resolver.serviceId,projectId:resolver.projectId,name:'fbmn-resolver',region:'ap-southeast-1'};
 async function live(override=record){
  const a=await sdk.showApp({appId:expected.id});need(a.isOk(),'rollout_directory_service');
  const id=a.value.latestDeploymentId;
  verifyLiveApiService(a.value,expected,{id,origin:resolver.origin});
  const h=await sdk.listDeployments({appId:expected.id});need(h.isOk(),'rollout_directory_service');
  checkHistory(h.value,id,expected.id,record.previousVersion,override.resolverCandidate);return id;
 }
 async function save(next){
  await recheck();need(equal(await variable(receiptName),raw),'rollout_directory_receipt_changed');
  try{await variable(receiptName,raw===null?'POST':'PATCH',next);}catch{}
  return readReceiptAfterWrite(()=>variable(receiptName),raw,next);
 }
 let id=await live(),candidate=record.resolverCandidate;
 if(record.completed){
  need(id===candidate,'rollout_directory_service');
  const old=await sdk.showDeployment({deploymentId:record.previousVersion});
  need(old.isOk()&&old.value.serviceId===expected.id&&old.value.status==='stopped','rollout_directory_service');
  return candidate;
 }
 if(id===record.previousVersion){
  if(!candidate){
   await recheck();need(await live()===id,'rollout_directory_service');
   writeFileSync(join(prepared.appPath,'provision-config.json'),JSON.stringify({schema:1,role:'fbmn-resolver',sourceSha:source,...legacyProof,directoryProof:prepared.readerProof}),{mode:0o600,flag:'wx'});
   const d=await sdk.deploy({appId:expected.id,strategy:new PreBuilt({appPath:prepared.appPath,entrypoint:'provision.mjs'}),portMapping:{http:8080},skipPromote:true,timeoutSeconds:180,signal:AbortSignal.timeout(240000)});
   need(d.isOk(),'rollout_directory_deploy');const v=d.value;candidate=v.deploymentId;
   need(version(candidate)&&v.appId===expected.id&&canonical(v.projectId)===canonical(expected.projectId)&&v.appName===expected.name&&v.region===expected.region&&v.promoted===false,'rollout_directory_service');
   const next=directoryReceipt({...record,resolverCandidate:candidate},source,record.previousVersion);
   console.log('FBMN independent Resolver candidate '+candidate);
   const observed=await save(next);
   if(!equal(observed,next)){
    need(equal(observed,raw)&&await live(next)===id,'rollout_directory_receipt_changed');
    await stopOwnedVersion(sdk,candidate,expected.id,{expectedLive:id});throw Error('rollout_directory_receipt_write');
   }
   raw=observed;record=next;
  }
  const d=await sdk.showDeployment({deploymentId:candidate});need(d.isOk()&&d.value.id===candidate&&d.value.serviceId===expected.id&&d.value.status!=='stopped','rollout_directory_service');
  const domain=d.value.previewDomain,endpoint=new URL(domain?.startsWith('https://')?domain:'https://'+domain);
  need(endpoint.protocol==='https:'&&endpoint.pathname==='/'&&!endpoint.port&&!endpoint.username&&!endpoint.password&&!endpoint.search&&!endpoint.hash&&/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.prisma\.(?:build|app)$/.test(endpoint.hostname)&&endpoint.origin!==resolver.origin,'rollout_directory_service');
  await waitDirectory(async()=>probeDirectory(endpoint.origin,await prepared.proof(),{independent:true}),12,pause);
  await recheck();need(await live()===record.previousVersion,'rollout_directory_service');
  const promote=await sdk.promote({appId:expected.id,deploymentId:candidate,timeoutSeconds:120,signal:AbortSignal.timeout(150000)});
  need(promote.isOk(),'rollout_directory_promote');
 }
 need(await live()===candidate,'rollout_directory_service');
 await waitDirectory(async()=>probeDirectory(resolver.origin,await prepared.proof(),{independent:true}),12,pause);
 await recheck();need(await live()===candidate,'rollout_directory_service');
 await stopOwnedVersion(sdk,record.previousVersion,expected.id,{expectedLive:candidate});
 need(await live()===candidate,'rollout_directory_service');
 // Complete the final census and live route proof before retaining completion.
 await waitDirectory(async()=>probeDirectory(resolver.origin,await prepared.proof(),{independent:true}),12,pause);
 const next={...record,completed:true},observed=await save(next);
 need(equal(observed,next),'rollout_directory_receipt_write');
 return candidate;
}
