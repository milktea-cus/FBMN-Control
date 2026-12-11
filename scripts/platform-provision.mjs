// LOT 06E: provision only isolated Resolver/Relay roles, never mutate the
// existing Order/Control runtimes or their independently protected policies.
import {createHash,createPrivateKey,randomBytes,sign} from 'node:crypto';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,rmSync,appendFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {context,workspace,cliResult,rows,platformCliPath} from './prisma-inventory.mjs';
import {pinFor,verifyMainCi} from './prisma-service-prepare.mjs';
import {roleKeys,configurationDigest} from './platform-runtime-proof.mjs';
import {parseReceipts,roleArtifactDigest,verifyReceiptConfiguration,roleHistory,resumeCandidate} from './platform-provision-state.mjs';
const region='ap-southeast-1',org='milktea',repo='milktea-cus/FBMN-Control',environment='fbmn-instance-production';
const prismaBase='https://api.prisma.io/v1',tursoBase='https://api.turso.tech/v1/organizations/'+org;
const githubRepoBase='https://api.github.com/repos/'+repo,githubBase=githubRepoBase+'/environments/'+environment;
const existing={'fbmn-control':'efbzvt9xba8c7om7od49smet','fbmn-order':'ljz0slruw02mndemnp92loz2'};
const roles=['fbmn-resolver','fbmn-relay'];
const durable=['FBMN_RESOLVER_LOOKUP_KEY','FBMN_RELAY_WRAP_KEY','FBMN_FIRST_NPP_RELAY_TOKEN','FBMN_RELAY_DB_AUTH_TOKEN'];
const required=['FBMN_PRISMA_PROVISION_TOKEN','FBMN_TURSO_PLATFORM_TOKEN','FBMN_GITHUB_CONFIG_TOKEN','FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT'];
const relayHost='fbmn-relay-milktea.aws-ap-southeast-1.turso.io';
const need=(ok,code)=>{if(!ok)throw Error(code);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const canonical=id=>typeof id==='string'?id.replace(/^proj_/,''):null;
const validId=id=>typeof id==='string'&&/^(?:proj_)?[a-z0-9]{16,40}$/.test(id);
const digest=s=>createHash('sha256').update(s).digest('hex');
const fresh=()=>randomBytes(32).toString('base64url');
const validSecret=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s)&&Buffer.from(s,'base64url').toString('base64url')===s;
const validToken=s=>typeof s==='string'&&s.length>=16&&s.length<=8192&&s===s.trim()&&!/[\x00-\x20\x7f]/.test(s);
const projectWorkspace=p=>typeof p?.workspace?.id==='string'?p.workspace.id.replace(/^wksp_/,''):null;
const publicOrigin=value=>{
 need(typeof value==='string','invalid_provider_origin');
 const u=new URL(value.startsWith('https://')?value:'https://'+value);
 need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&u.pathname==='/'&&!u.search&&!u.hash&&/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.prisma\.(?:build|app)$/.test(u.hostname),'invalid_provider_origin');
 return u.origin;
};
export function selectProject(all,name,optional=false){
 need(Array.isArray(all)&&all.length<=1000&&(Object.hasOwn(existing,name)||roles.includes(name)),'invalid_inventory');
 const matches=all.filter(p=>projectWorkspace(p)===workspace&&(p.name?.toLowerCase()===name||p.logicalId?.toLowerCase()===name));
 need(matches.length<=1,'project_ambiguous');
 if(!matches.length){need(optional&&roles.includes(name),'existing_project_missing');return null;}
 const p=matches[0];
 need(p.name===name,'project_name_mismatch');
 need(validId(p.id),'project_id_invalid');
 if(Object.hasOwn(existing,name)){
  // A project default is only a fallback for new resources, not the region of
  // an already deployed Compute service. Keep the exact project/workspace pin
  // and verify the existing service itself before any provisioning writes.
  need(canonical(p.id)===existing[name],'existing_project_mismatch');
 }else{
  need(!Object.values(existing).includes(canonical(p.id)),'project_alias');
  need(p.defaultRegion===region,'project_region_mismatch');
 }
 return p;
}
export async function verifyExistingServices(projects,sdk){
 const proofs=[];
 for(const name of Object.keys(existing)){
  const project=selectProject(projects,name),pin=pinFor(name);
  const result=await sdk.showApp({appId:pin.serviceId});
  need(result.isOk(),'existing_service_read_failed');
  const service=result.value;
  need(service?.id===pin.serviceId&&canonical(service.projectId)===existing[name]&&service.name===name,'existing_service_identity_mismatch');
  need(service.region===region,'existing_service_region_mismatch');
  // Only allowlisted public metadata is logged, never a provider row.
  const defaultRegion=project.defaultRegion;
  proofs.push({name,projectId:project.id,serviceId:service.id,serviceRegion:service.region,
   projectDefaultRegion:defaultRegion==null?'unset':typeof defaultRegion==='string'&&/^[a-z0-9-]{1,40}$/.test(defaultRegion)?defaultRegion:'invalid'});
 }
 return proofs;
}
// Never echo subprocess stderr, stdout, command arguments or provider URLs:
// gh may include sensitive content there. Return only fixed phases/statuses.
export function githubWriteDiagnostic(result,kind){
 need(['secret','receipt'].includes(kind),'github_write_kind_invalid');
 if(result?.status===0&&!result.error)return null;
 const prefix='github_'+kind;
 const system={ENOENT:'cli_missing',EACCES:'cli_not_executable',ETIMEDOUT:'cli_timeout',ENOBUFS:'cli_output_limit'};
 if(Object.hasOwn(system,result?.error?.code??''))return prefix+'_'+system[result.error.code];
 const stderr=typeof result?.stderr==='string'?result.stderr.slice(0,65536):'';
 const phase=kind==='secret'&&stderr.includes('failed to fetch public key:')?'public_key':'write';
 const status=/\bHTTP ([1-5][0-9]{2})\b/.exec(stderr);
 if(status)return prefix+'_'+phase+'_http_'+status[1];
 if(stderr.includes('failed to read from standard input:'))return prefix+'_stdin_failed';
 if(result?.signal)return prefix+'_cli_interrupted';
 return prefix+'_'+phase+'_failed';
}
export function selectDb(all,name,optional=false){
 need(Array.isArray(all)&&all.length<=1000&&['fbmn-order','fbmn-control','fbmn-relay'].includes(name),'invalid_inventory');
 const matches=all.filter(d=>d.Name?.toLowerCase()===name||d.Hostname===name+'-'+org+'.aws-ap-southeast-1.turso.io');
 need(matches.length<=1,'database_ambiguous');
 if(!matches.length){need(optional&&name==='fbmn-relay','existing_database_missing');return null;}
 const d=matches[0];
 need(d.Name===name&&typeof d.DbId==='string'&&/^[a-f0-9-]{36}$/.test(d.DbId)&&d.Hostname===name+'-'+org+'.aws-ap-southeast-1.turso.io'&&['aws-ap-southeast-1','ap-southeast-1'].includes(d.primaryRegion)&&typeof d.group==='string'&&/^[a-z0-9_-]{1,100}$/.test(d.group)&&d.block_reads!==true&&d.block_writes!==true,'database_identity_mismatch');
 if(name==='fbmn-relay')need(d.parent==null,'relay_database_not_independent');
 return d;
}
export function roleVariables(actual,allowed){
 need(Array.isArray(actual)&&actual.length<=allowed.length,'role_variables_conflict');
 const names=actual.map(x=>x.name??x.key);
 need(new Set(names).size===names.length&&names.every(x=>allowed.includes(x)),'role_variables_conflict');return new Set(names);
}
export function authorizeContext(env,event){
 need(context(env,event,'provision-platform')==='fbmn-control'&&env.GITHUB_REPOSITORY===repo&&env.GITHUB_RUN_ATTEMPT==='1','untrusted_context');
 need(required.filter(k=>k!=='FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT').every(k=>validToken(env[k]))&&typeof env.FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT==='string','provision_credentials_missing');
}
async function request(base,path,token,method='GET',body=undefined){
 need([prismaBase,tursoBase,githubBase,githubRepoBase].includes(base)&&(path.startsWith('/')||base===githubBase&&path==='')&&!path.startsWith('//')&&validToken(token),'invalid_provider_request');
 let response;
 try{response=await fetch(base+path,{method,redirect:'error',signal:AbortSignal.timeout(30000),headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});}
 catch{throw Error('provider_network_failed');}
 if(!response.ok){await response.body?.cancel();throw Error((base===prismaBase?'prisma':base===tursoBase?'turso':'github')+'_http_'+response.status);}
 const reader=response.body?.getReader();need(reader,'provider_response_missing');const chunks=[];let size=0;
 try{for(;;){const x=await reader.read();if(x.done)break;size+=x.value.length;need(size<=2*1024*1024,'provider_response_size');chunks.push(x.value);}}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('provider_response_invalid');}
}
async function listProjects(token){
 let cursor=null;const all=[];
 for(let i=0;i<20;i++){
  const q=await request(prismaBase,'/projects?limit=100'+(cursor?'&cursor='+encodeURIComponent(cursor):''),token);
  need(Array.isArray(q.data)&&q.data.length<=100&&q.pagination&&typeof q.pagination.hasMore==='boolean','invalid_inventory');
  all.push(...q.data);need(all.length<=1000,'invalid_inventory');if(!q.pagination.hasMore)return all;
  const next=q.pagination.nextCursor;need(typeof next==='string'&&next.length>0&&next.length<=1024&&next!==cursor,'invalid_inventory');cursor=next;
 }throw Error('inventory_incomplete');
}
async function listDb(token){const r=await request(tursoBase,'/databases',token);need(Array.isArray(r.databases),'invalid_inventory');return r.databases;}
async function listSecrets(token){
 const r=await request(githubBase,'/secrets?per_page=100',token);
 need(Array.isArray(r.secrets)&&r.total_count===r.secrets.length&&r.secrets.every(x=>/^[A-Z_][A-Z0-9_]*$/.test(x.name)),'github_secret_inventory_incomplete');return new Set(r.secrets.map(x=>x.name));
}
async function fcmValidate(raw){
 let a,key;
 try{a=JSON.parse(raw);need(a.type==='service_account'&&a.project_id==='fbmn-order'&&typeof a.client_email==='string'&&a.client_email.endsWith('@fbmn-order.iam.gserviceaccount.com')&&raw.length<=8192,'firebase_identity_mismatch');key=createPrivateKey(a.private_key);need(key.asymmetricKeyType==='rsa','firebase_identity_mismatch');}
 catch{throw Error('firebase_identity_mismatch');}
 const now=Math.floor(Date.now()/1000),url='https://oauth2.googleapis.com/token',b64=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
 const msg=b64({alg:'RS256',typ:'JWT'})+'.'+b64({iss:a.client_email,scope:'https://www.googleapis.com/auth/firebase.messaging',aud:url,iat:now,exp:now+600});
 const assertion=msg+'.'+sign('RSA-SHA256',Buffer.from(msg),key).toString('base64url');
 const auth=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
 if(!auth.ok){await auth.body?.cancel();throw Error('firebase_oauth_http_'+auth.status);}
 const t=(await auth.json()).access_token;need(validToken(t),'firebase_oauth_invalid');
 const check=await fetch('https://fcm.googleapis.com/v1/projects/fbmn-order/messages:send',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+t,'Content-Type':'application/json'},body:JSON.stringify({validate_only:true,message:{topic:'fbmn-commissioning-validation',data:{kind:'commissioning_check'}}})});
 await check.body?.cancel();need(check.ok,'firebase_validate_http_'+check.status);
}
async function main(env){
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));authorizeContext(env,event);await verifyMainCi(env,'fbmn-control');
 const pt=env.FBMN_PRISMA_PROVISION_TOKEN,tt=env.FBMN_TURSO_PLATFORM_TOKEN,gt=env.FBMN_GITHUB_CONFIG_TOKEN;
 const [projects,databases,ghEnv,names,groups]=await Promise.all([listProjects(pt),listDb(tt),request(githubBase,'',gt),listSecrets(gt),request(tursoBase,'/groups',tt)]);
 for(const n of Object.keys(existing)){selectProject(projects,n);selectDb(databases,n);}
 need(ghEnv.name===environment&&ghEnv.deployment_branch_policy?.custom_branch_policies===true,'github_environment_mismatch');
 const rules=await request(githubBase,'/deployment-branch-policies?per_page=100',gt);
 need(rules.total_count===1&&rules.branch_policies?.length===1&&rules.branch_policies[0].name==='main'&&(rules.branch_policies[0].type??'branch')==='branch','github_environment_mismatch');
 need(required.every(k=>names.has(k)),'provision_credentials_missing');await fcmValidate(env.FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT);
 const found=Object.fromEntries(roles.map(n=>[n,selectProject(projects,n,true)]));
 const receiptName='FBMN_PLATFORM_ROLES_RECEIPT';
 async function readReceipt(){
  let r;try{r=await request(githubBase,'/variables/'+receiptName,gt);}catch(e){if(e.message==='github_http_404')return {};throw e;}
  need(r.name===receiptName&&typeof r.value==='string'&&r.value.length<=8192,'role_receipt_invalid');return parseReceipts(JSON.parse(r.value));
 }
 let receipts=await readReceipt();
 // A newer exact owner command may resume an older verified deployment only
 // when the code/dependencies and configuration still match. No receipt edit
 // or old-SHA command is needed; current main CI remains required.
 for(const source of new Set(Object.values(receipts).map(x=>x.sourceSha))){
  if(source===env.GITHUB_SHA)continue;
  const comparison=await request(githubRepoBase,'/compare/'+source+'...'+env.GITHUB_SHA,env.GH_TOKEN);
  need(comparison.merge_base_commit?.sha===source&&['ahead','identical'].includes(comparison.status),'role_source_not_ancestor');
  const history=await request(githubRepoBase,'/actions/runs?head_sha='+source+'&event=push&per_page=100',env.GH_TOKEN);
  for(const name of ['FBMN Control CI','Order-Control integration']){
   const runs=(history.workflow_runs??[]).filter(r=>r.name===name&&r.head_sha===source&&r.event==='push'&&r.head_branch==='main').sort((a,b)=>b.id-a.id);
   need(runs.length&&runs[0].status==='completed'&&runs[0].conclusion==='success'&&runs[0].repository?.id===1489891113&&runs[0].head_repository?.id===1489891113,'role_source_ci_unverified');
  }
 }
 const relayDb=selectDb(databases,'fbmn-relay',true),controlDb=selectDb(databases,'fbmn-control');
 const group=groups.groups?.find(x=>x.name===controlDb.group);
 need(group&&Array.isArray(group.locations)&&group.locations.some(x=>['aws-ap-southeast-1','ap-southeast-1'].includes(x)),'relay_group_mismatch');
 console.log('FBMN inventory '+JSON.stringify({existingProjects:Object.entries(existing).map(([name,id])=>({name,id})),existingDatabases:Object.keys(existing).map(name=>{const d=selectDb(databases,name);return {name,id:d.DbId,host:d.Hostname,group:d.group};}),roles:roles.map(name=>({name,projectId:found[name]?.id??null})),relayDatabase:relayDb?{id:relayDb.DbId,host:relayDb.Hostname,group:relayDb.group}:null,firebaseValidateOnly:true}));
 const dir=mkdtempSync(join(tmpdir(),'fbmn-platform-'));
 try{
  mkdirSync(join(dir,'home'));
  const base={PATH:env.PATH,HOME:join(dir,'home'),TMPDIR:dir,CI:'true',NO_COLOR:'1'},cli=platformCliPath(env.RUNNER_TEMP);
  const call=(args,extra={})=>spawnSync('bun',[cli,...args],{cwd:dir,env:{...base,PRISMA_SERVICE_TOKEN:pt,PRISMA_WORKSPACE_ID:workspace,...extra},encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});
  const read=(args,phase)=>rows(cliResult(call(args),phase),phase);
  const mutate=(args,extra={})=>{const r=call(args,extra);need(r.status===0,'prisma_mutation_failed');};
  async function saveReceipt(name,value){
   parseReceipts({[name]:value});const current=await readReceipt();need(JSON.stringify(current)===JSON.stringify(receipts),'role_receipt_changed');
   const next={...receipts,[name]:value},raw=JSON.stringify(next);
   const r=spawnSync('gh',['variable','set',receiptName,'--repo',repo,'--env',environment,'--body',raw],{cwd:dir,env:{...base,GH_TOKEN:gt,GH_HOST:'github.com'},encoding:'utf8',timeout:30000,maxBuffer:65536});
   const failure=githubWriteDiagnostic(r,'receipt');need(failure===null,failure);const after=await readReceipt();need(JSON.stringify(after)===raw,'github_receipt_readback_failed');receipts=after;
  }
  const vars=(id,role='production')=>read(['project','env','list','--project',id,'--role',role,'--json'],'variables');
  const branchList=id=>read(['branch','list','--project',id,'--json'],'branches');
  const serviceList=id=>read(['service','list','--project',id,'--branch','main','--json'],'services');
  const {ComputeClient,PreBuilt}=await import('@prisma/compute-sdk');
  const {createManagementApiClient}=await import('@prisma/management-api-sdk');
  const sdk=new ComputeClient(createManagementApiClient({token:pt}));
  console.log('FBMN existing services verified '+JSON.stringify(await verifyExistingServices(projects,sdk)));
  const packageFor=name=>resolve(env.RUNNER_TEMP,'fbmn-production-api',name==='fbmn-resolver'?'resolver':'relay');
  const artifacts=Object.fromEntries(roles.map(name=>[name,roleArtifactDigest(packageFor(name))]));
  async function inspectRole(p,name){
   const branches=branchList(p.id);need(branches.length<=1&&branches.every(b=>b.name==='main'&&b.role==='production'&&/^br_[a-z0-9]+$/.test(b.id)),'role_branch_conflict');
   const services=branches.length?serviceList(p.id):[];need(services.length<=1&&services.every(s=>s.name===name&&/^cps_[a-z0-9]+$/.test(s.id)&&s.region===region),'role_service_conflict');
   const present=roleVariables(vars(p.id),roleKeys[name]);need(vars(p.id,'preview').length===0,'role_preview_variables_conflict');
   // Existing names alone never establish value identity. Unknown prior
   // configuration is refused before any write; recorded retries will also
   // validate actual injected values in the process before importing runtime.
   need(present.size===0||receipts[name],'role_configuration_requires_adoption');
   let disposition={kind:'empty',id:null};
   if(services.length){
    const s=services[0],app=await sdk.showApp({appId:s.id}),history=await sdk.listDeployments({appId:s.id});
    need(app.isOk()&&history.isOk()&&app.value.id===s.id&&canonical(app.value.projectId)===canonical(p.id)&&app.value.name===name&&app.value.region===region&&(app.value.latestDeploymentId??null)===(s.liveVersionId??null),'role_service_identity_mismatch');
    disposition=roleHistory({name,projectId:p.id,branchId:branches[0].id,serviceId:s.id,liveId:s.liveVersionId??null},history.value,receipts[name]);
    if(disposition.kind==='live')need(publicOrigin(s.liveUrl)===publicOrigin(app.value.appEndpointDomain),'role_live_readback_failed');
   }else need(!receipts[name],'role_receipt_identity_mismatch');
   return {branches,services,present,disposition};
  }
  // Check both histories before creating secrets, DBs, variables or projects.
  const inspected={};for(const name of roles)if(found[name])inspected[name]=await inspectRole(found[name],name);
  const existingControlVars=new Set(vars('proj_'+existing['fbmn-control']).map(x=>x.name??x.key));
  const existingOrderVars=new Set(vars('proj_'+existing['fbmn-order']).map(x=>x.name??x.key));
  const neededKeys={
   FBMN_RESOLVER_LOOKUP_KEY:inspected['fbmn-resolver']?.present.has('FBMN_RESOLVER_LOOKUP_KEY')||existingControlVars.has('FBMN_RESOLVER_LOOKUP_KEY'),
   FBMN_RELAY_WRAP_KEY:inspected['fbmn-relay']?.present.has('FBMN_RELAY_WRAP_KEY'),
   FBMN_FIRST_NPP_RELAY_TOKEN:inspected['fbmn-relay']?.present.has('FBMN_RELAY_SCOPES_JSON')||existingOrderVars.has('FBMN_CUSTOMER_RELAY_TOKEN'),
   FBMN_RELAY_DB_AUTH_TOKEN:inspected['fbmn-relay']?.present.has('FBMN_RELAY_DB_AUTH_TOKEN')
  };
  for(const k of durable){need(!neededKeys[k]||names.has(k),'existing_credential_requires_adoption');if(names.has(k))need(k==='FBMN_RELAY_DB_AUTH_TOKEN'?validToken(env[k]):validSecret(env[k]),'durable_secret_unavailable');else need(!env[k],'secret_inventory_mismatch');}
  const expectedValues=()=>({
   'fbmn-resolver':{FBMN_RESOLVER_LOOKUP_KEY:env.FBMN_RESOLVER_LOOKUP_KEY},
   'fbmn-relay':{FBMN_RELAY_DB_URL:'libsql://'+relayHost,FBMN_RELAY_DB_AUTH_TOKEN:env.FBMN_RELAY_DB_AUTH_TOKEN,FBMN_RELAY_WRAP_KEY:env.FBMN_RELAY_WRAP_KEY,FBMN_RELAY_SCOPES_JSON:JSON.stringify([{instanceId:'fbmn-order',credentialHash:digest(env.FBMN_FIRST_NPP_RELAY_TOKEN??'')}]),FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT:env.FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT}
  });
  for(const [name,receipt] of Object.entries(receipts))verifyReceiptConfiguration(receipt,artifacts[name],expectedValues()[name]);
  async function retain(k,value){
   need(durable.includes(k)&&!names.has(k),'secret_overwrite_refused');need(!(await listSecrets(gt)).has(k),'secret_overwrite_refused');
   const r=spawnSync('gh',['secret','set',k,'--repo',repo,'--env',environment],{cwd:dir,env:{...base,GH_TOKEN:gt,GH_HOST:'github.com'},input:value,encoding:'utf8',timeout:30000,maxBuffer:65536});
   const failure=githubWriteDiagnostic(r,'secret');need(failure===null,failure);need((await listSecrets(gt)).has(k),'github_secret_readback_failed');names.add(k);env[k]=value;
  }
  for(const k of durable.filter(k=>k!=='FBMN_RELAY_DB_AUTH_TOKEN'))if(!names.has(k))await retain(k,fresh());
  let db=relayDb;
  if(!db){
   need(!names.has('FBMN_RELAY_DB_AUTH_TOKEN'),'relay_db_identity_unknown');await verifyMainCi(env,'fbmn-control');
   await request(tursoBase,'/databases',tt,'POST',{name:'fbmn-relay',group:controlDb.group});
   for(let i=0;i<12&&!db;i++){db=selectDb(await listDb(tt),'fbmn-relay',true);if(!db)await sleep(2000);}need(db,'relay_database_readback_failed');
  }
  need(db.Hostname===relayHost&&!Object.keys(existing).some(n=>selectDb(databases,n).DbId===db.DbId),'relay_database_alias');
  if(!names.has('FBMN_RELAY_DB_AUTH_TOKEN')){
   const token=(await request(tursoBase,'/databases/fbmn-relay/auth/tokens?authorization=full-access',tt,'POST',{})).jwt;
   need(validToken(token),'relay_token_invalid');await retain('FBMN_RELAY_DB_AUTH_TOKEN',token);
  }
  const relayPackage=packageFor('fbmn-relay'),require=createRequire(join(relayPackage,'package.json'));
  const dbClient=require('@libsql/client/web').createClient({url:'libsql://'+relayHost,authToken:env.FBMN_RELAY_DB_AUTH_TOKEN});
  try{
   const count=Number((await dbClient.execute('SELECT count(*) AS n FROM sqlite_schema')).rows[0]?.n);
   if(count!==0){
    const wanted=JSON.parse(readFileSync(join(relayPackage,'schema.json'),'utf8')).schema;
    need(Array.isArray(wanted)&&wanted.every(x=>['table','index'].includes(x.type)&&/^relay_[a-z_]+$/.test(x.name)),'relay_schema_refused');
    const actual=(await dbClient.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE substr(name,1,7) != 'sqlite_' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END,name")).rows.map(({type,name,tbl_name,sql})=>({type,name,tbl_name,sql}));
    need(JSON.stringify(actual)===JSON.stringify(wanted),'relay_database_not_empty_requires_adoption');
    for(const t of wanted.filter(x=>x.type==='table'))need(Number((await dbClient.execute('SELECT count(*) AS n FROM '+t.name)).rows[0]?.n)===0,'relay_database_not_empty_requires_adoption');
   }
  }finally{dbClient.close();}
  const values=expectedValues(),result={sourceSha:env.GITHUB_SHA,relayDatabase:{id:db.DbId,host:db.Hostname,group:db.group},roles:{}};
  async function addVars(id,desired,allowed){
   const before=roleVariables(vars(id),allowed);
   for(const [k,v] of Object.entries(desired))if(!before.has(k))mutate(['project','env','add',k,'--project',id,'--role','production','--json'],{[k]:v});
   const after=roleVariables(vars(id),allowed);need(Object.keys(desired).every(k=>after.has(k)),'role_variables_readback_failed');
   // This metadata is NOT a value proof. The guarded entrypoint validates the
   // exact values, including DB URL, before it imports index.mjs.
  }
  async function probe(origin,name){
   const get=path=>fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(5000),cache:'no-store'});
   const post=(path,body)=>fetch(origin+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
   for(let i=0;i<25;i++){
    try{
     const health=await get('/health'),h=health.ok?await health.json():null;if(!health.ok)await health.body?.cancel();
     if(h?.ok===true){
      const admin=await post('/admin/v1/list',{}),blocked=admin.status===404;await admin.body?.cancel();
      if(blocked&&name==='fbmn-relay'){
       const ready=await get('/readyz'),v=ready.ok?await ready.json():null;if(!ready.ok)await ready.body?.cancel();
       const auth=await post('/v1/relay/register',{}),denied=auth.status===401;await auth.body?.cancel();if(v?.status==='ready'&&denied)return;
      }else if(blocked&&name==='fbmn-resolver'){
       const invitation=await get('/npp/FBMN-COMMISSIONING'),html=invitation.ok?await invitation.text():'';if(!invitation.ok)await invitation.body?.cancel();
       const invalid=await post('/api/v1/resolve',{}),denied=invalid.status===400;await invalid.body?.cancel();if(invitation.status===200&&html.includes('FBMN Order')&&denied)return;
      }
     }
    }catch{}
    await sleep(2000);
   }throw Error('role_readiness_unverified');
  }
  for(const name of roles){
   await verifyMainCi(env,'fbmn-control');let p=selectProject(await listProjects(pt),name,true);
   if(!p){
    await request(prismaBase,'/projects',pt,'POST',{name,logicalId:name,region,workspaceId:workspace,createDatabase:false});
    for(let i=0;i<12&&!p;i++){p=selectProject(await listProjects(pt),name,true);if(!p)await sleep(2000);}need(p,'project_readback_failed');
   }
   let state=await inspectRole(p,name);
   if(!state.services.length){mutate(['service','create',name,'--project',p.id,'--branch','main','--region',region,'--json']);state=await inspectRole(p,name);}
   need(state.branches.length===1&&state.services.length===1,'role_service_readback_failed');
   const service=state.services[0],branch=state.branches[0],appPath=packageFor(name);
   let record=receipts[name];
   if(record)verifyReceiptConfiguration(record,artifacts[name],values[name]);
   if(state.disposition.kind==='empty'){
    const salt=randomBytes(32).toString('hex');
    record={name,sourceSha:env.GITHUB_SHA,projectId:p.id,branchId:branch.id,serviceId:service.id,deploymentId:null,artifactDigest:artifacts[name],configuration:{salt,digest:configurationDigest(name,values[name],salt)}};
    // Intent is retained before any variables or deployment are written, so
    // partial configuration can be safely resumed without overwriting it.
    await saveReceipt(name,record);await addVars(p.id,values[name],roleKeys[name]);
    const proof={schema:1,role:name,sourceSha:record.sourceSha,...record.configuration};
    writeFileSync(join(appPath,'provision-config.json'),JSON.stringify(proof),{flag:'wx',mode:0o600});
    await verifyMainCi(env,'fbmn-control');
    const deploy=await sdk.deploy({appId:service.id,strategy:new PreBuilt({appPath,entrypoint:'provision.mjs'}),portMapping:{http:8080},skipPromote:true,timeoutSeconds:180,signal:AbortSignal.timeout(240000)});
    need(deploy.isOk(),'role_deploy_failed');const v=deploy.value,id=v.deploymentId;
    need(v.appId===service.id&&canonical(v.projectId)===canonical(p.id)&&v.appName===name&&v.region===region&&v.promoted===false&&/^cpv_[a-z0-9]+$/.test(id),'role_deployment_identity_mismatch');
    record={...record,deploymentId:id};await saveReceipt(name,record);
    console.log('FBMN role version '+JSON.stringify({name,projectId:p.id,branchId:branch.id,serviceId:service.id,deploymentId:id}));
   }
   need(record?.deploymentId,'role_receipt_invalid');
   const getApp=async id=>{const r=await sdk.showApp({appId:id});need(r.isOk(),'role_live_readback_failed');return r.value;};
   let live;
   if(state.disposition.kind==='live')live=await getApp(service.id);
   else live=await resumeCandidate(record,{
    detail:async id=>{const r=await sdk.showDeployment({deploymentId:id});need(r.isOk(),'role_deployment_identity_mismatch');return r.value;},
    probe:endpoint=>probe(publicOrigin(endpoint),name),app:getApp,
    recheck:async()=>{await verifyMainCi(env,'fbmn-control');await inspectRole(p,name);},
    promote:async(appId,deploymentId)=>{const r=await sdk.promote({appId,deploymentId,timeoutSeconds:120,signal:AbortSignal.timeout(150000)});need(r.isOk(),'role_promotion_unknown');}
   });
   // On uncertainty retain the exact receipt/version. A subsequent authorized
   // run reprobes it; it never creates another version to mask ambiguity.
   need(live.id===service.id&&canonical(live.projectId)===canonical(p.id)&&live.latestDeploymentId===record.deploymentId,'role_live_readback_failed');
   const origin=publicOrigin(live.appEndpointDomain);await probe(origin,name);
   result.roles[name]={sourceSha:record.sourceSha,projectId:p.id,branchId:branch.id,serviceId:service.id,deploymentId:record.deploymentId,origin,ready:true};
   console.log('FBMN role live '+JSON.stringify({name,...result.roles[name]}));
  }
  need(result.roles['fbmn-resolver'].origin!==result.roles['fbmn-relay'].origin,'role_origin_alias');
  // Existing Control/Order require their own FBMN_RELEASE_POLICY decision and
  // authenticated handoff verification at activation. This role provisioner
  // cannot write either project, assume existing variable values, or claim it.
  result.existingProjectsModified=false;result.handoffVerified=false;
  result.controlBusinessEnabled=false;result.orderBusinessEnabled=false;
  console.log('FBMN isolated roles provisioned '+JSON.stringify(result));
  if(env.GITHUB_STEP_SUMMARY)appendFileSync(env.GITHUB_STEP_SUMMARY,'# FBMN isolated platform roles\n\n```json\n'+JSON.stringify(result,null,2)+'\n```\nExisting Order/Control unchanged; authenticated handoff pending.\n');
 }finally{rmSync(dir,{recursive:true,force:true});}
}
const safe=/^(?:[a-z_]+_(?:http_)?[0-9]{3}|[a-z][a-z0-9_]{1,90})$/;
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main(process.env).catch(e=>{
 const code=typeof e?.message==='string'&&safe.test(e.message)&&/^(?:untrusted_context|(?:project|existing|database|relay|role|firebase|prisma|turso|github|provider|provision|invalid|inventory|durable|secret|main|version|ci)_)/.test(e.message)?e.message:'provision_failed';
 console.error('FBMN platform provision stopped: '+code);process.exitCode=1;
});
