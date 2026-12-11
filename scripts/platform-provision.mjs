// LOT 06E. Provision only the two independent, missing platform roles.
// All mutation runs on reviewed main in the existing owner-only environment.
// Provider tokens/keys are used only at their intended endpoints, never printed.
import {createHash,createPrivateKey,randomBytes,sign} from 'node:crypto';
import {readFileSync,mkdtempSync,mkdirSync,rmSync,appendFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {context,workspace,cliResult,rows,platformCliPath} from './prisma-inventory.mjs';
import {verifyMainCi} from './prisma-service-prepare.mjs';
import {stopOwnedVersion} from './first-schema-cleanup.mjs';

const region='ap-southeast-1',org='milktea',repo='milktea-cus/FBMN-Control',environment='fbmn-instance-production';
const prismaBase='https://api.prisma.io/v1',tursoBase='https://api.turso.tech/v1/organizations/'+org,githubBase='https://api.github.com/repos/'+repo+'/environments/'+environment;
const existing={'fbmn-control':'efbzvt9xba8c7om7od49smet','fbmn-order':'ljz0slruw02mndemnp92loz2'};
const roles=['fbmn-resolver','fbmn-relay'];
const resolverVars=['FBMN_RESOLVER_LOOKUP_KEY'],relayVars=['FBMN_RELAY_DB_URL','FBMN_RELAY_DB_AUTH_TOKEN','FBMN_RELAY_WRAP_KEY','FBMN_RELAY_SCOPES_JSON','FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT'];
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
 need(p.name===name&&validId(p.id)&&p.defaultRegion===region,'project_identity_mismatch');
 if(Object.hasOwn(existing,name))need(canonical(p.id)===existing[name],'existing_project_mismatch');
 else need(!Object.values(existing).includes(canonical(p.id)),'project_alias');
 return p;
}
export function selectDb(all,name,optional=false){
 need(Array.isArray(all)&&all.length<=1000&&['fbmn-order','fbmn-control','fbmn-relay'].includes(name),'invalid_inventory');
 const matches=all.filter(d=>d.Name?.toLowerCase()===name||d.Hostname===name+'-'+org+'.aws-ap-southeast-1.turso.io');
 need(matches.length<=1,'database_ambiguous');
 if(!matches.length){need(optional&&name==='fbmn-relay','existing_database_missing');return null;}
 const d=matches[0];
 need(d.Name===name&&typeof d.DbId==='string'&&/^[a-f0-9-]{36}$/.test(d.DbId)&&d.Hostname===name+'-'+org+'.aws-ap-southeast-1.turso.io'&&
 ['aws-ap-southeast-1','ap-southeast-1'].includes(d.primaryRegion)&&typeof d.group==='string'&&/^[a-z0-9_-]{1,100}$/.test(d.group)&&d.block_reads!==true&&d.block_writes!==true,'database_identity_mismatch');
 if(name==='fbmn-relay')need(d.parent==null,'relay_database_not_independent');
 return d;
}
export function roleVariables(actual,allowed){
 need(Array.isArray(actual)&&actual.length<=allowed.length,'role_variables_conflict');
 const names=actual.map(x=>x.name??x.key);
 need(new Set(names).size===names.length&&names.every(x=>allowed.includes(x)),'role_variables_conflict');
 return new Set(names);
}
export function authorizeContext(env,event){
 need(context(env,event,'provision-platform')==='fbmn-control'&&env.GITHUB_REPOSITORY===repo&&env.GITHUB_RUN_ATTEMPT==='1','untrusted_context');
 need(required.filter(k=>k!=='FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT').every(k=>validToken(env[k]))&&typeof env.FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT==='string','provision_credentials_missing');
}
async function request(base,path,token,method='GET',body=undefined,fetcher=fetch){
 // Callers supply fixed provider bases and reviewed paths only.
 need([prismaBase,tursoBase,githubBase].includes(base)&&(path.startsWith('/')||base===githubBase&&path==='')&&!path.startsWith('//')&&validToken(token),'invalid_provider_request');
 let response;
 try{response=await fetcher(base+path,{method,redirect:'error',signal:AbortSignal.timeout(30000),headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});}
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
  all.push(...q.data);need(all.length<=1000,'invalid_inventory');
  if(!q.pagination.hasMore)return all;
  const next=q.pagination.nextCursor;need(typeof next==='string'&&next.length>0&&next.length<=1024&&next!==cursor,'invalid_inventory');cursor=next;
 }
 throw Error('inventory_incomplete');
}
async function listDb(token){const r=await request(tursoBase,'/databases',token);need(Array.isArray(r.databases),'invalid_inventory');return r.databases;}
async function listSecrets(token){
 const r=await request(githubBase,'/secrets?per_page=100',token);
 need(Array.isArray(r.secrets)&&r.total_count===r.secrets.length&&r.secrets.every(x=>/^[A-Z_][A-Z0-9_]*$/.test(x.name)),'github_secret_inventory_incomplete');
 return new Set(r.secrets.map(x=>x.name));
}
async function fcmValidate(raw){
 let a,key;
 try{a=JSON.parse(raw);need(a.type==='service_account'&&a.project_id==='fbmn-order'&&typeof a.client_email==='string'&&a.client_email.endsWith('@fbmn-order.iam.gserviceaccount.com')&&raw.length<=8192,'firebase_identity_mismatch');key=createPrivateKey(a.private_key);need(key.asymmetricKeyType==='rsa','firebase_identity_mismatch');}
 catch{throw Error('firebase_identity_mismatch');}
 const now=Math.floor(Date.now()/1000),url='https://oauth2.googleapis.com/token';
 const b64=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
 const msg=b64({alg:'RS256',typ:'JWT'})+'.'+b64({iss:a.client_email,scope:'https://www.googleapis.com/auth/firebase.messaging',aud:url,iat:now,exp:now+600});
 const assertion=msg+'.'+sign('RSA-SHA256',Buffer.from(msg),key).toString('base64url');
 const auth=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
 if(!auth.ok){await auth.body?.cancel();throw Error('firebase_oauth_http_'+auth.status);}
 const t=(await auth.json()).access_token;need(validToken(t),'firebase_oauth_invalid');
 // validate_only guarantees no actual device/topic notification is sent.
 const check=await fetch('https://fcm.googleapis.com/v1/projects/fbmn-order/messages:send',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+t,'Content-Type':'application/json'},body:JSON.stringify({validate_only:true,message:{topic:'fbmn-commissioning-validation',data:{kind:'commissioning_check'}}})});
 await check.body?.cancel();need(check.ok,'firebase_validate_http_'+check.status);
}
async function main(env){
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));authorizeContext(env,event);await verifyMainCi(env,'fbmn-control');
 const pt=env.FBMN_PRISMA_PROVISION_TOKEN,tt=env.FBMN_TURSO_PLATFORM_TOKEN,gt=env.FBMN_GITHUB_CONFIG_TOKEN;
 const [projects,databases,ghEnv,names,groups]=await Promise.all([listProjects(pt),listDb(tt),request(githubBase,'',gt),listSecrets(gt),request(tursoBase,'/groups',tt)]);
 // Verify known targets first; never use another workspace or organization.
 for(const n of Object.keys(existing)){selectProject(projects,n);selectDb(databases,n);}
 need(ghEnv.name===environment&&ghEnv.deployment_branch_policy?.custom_branch_policies===true,'github_environment_mismatch');
 const rules=await request(githubBase,'/deployment-branch-policies?per_page=100',gt);
 need(rules.total_count===1&&rules.branch_policies?.length===1&&rules.branch_policies[0].name==='main','github_environment_mismatch');
 need(required.every(k=>names.has(k)),'provision_credentials_missing');
 await fcmValidate(env.FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT);
 const found=Object.fromEntries(roles.map(n=>[n,selectProject(projects,n,true)]));
 const receiptName='FBMN_PLATFORM_ROLES_RECEIPT';
 async function readReceipt(){
  let r;
  try{r=await request(githubBase,'/variables/'+receiptName,gt);}
  catch(e){if(e.message==='github_http_404')return {};throw e;}
  need(r.name===receiptName&&typeof r.value==='string'&&r.value.length<=8192,'role_receipt_invalid');
  const v=JSON.parse(r.value);need(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>roles.includes(k)),'role_receipt_invalid');
  for(const [name,x] of Object.entries(v))need(x?.sourceSha===env.GITHUB_SHA&&x.name===name&&validId(x.projectId)&&/^br_[a-z0-9]+$/.test(x.branchId)&&/^cps_[a-z0-9]+$/.test(x.serviceId)&&/^cpv_[a-z0-9]+$/.test(x.deploymentId),'role_receipt_invalid');
  return v;
 }
 let receipts=await readReceipt();
 const relayDb=selectDb(databases,'fbmn-relay',true),controlDb=selectDb(databases,'fbmn-control');
 const group=groups.groups?.find(x=>x.name===controlDb.group);
 need(group&&Array.isArray(group.locations)&&group.locations.some(x=>['aws-ap-southeast-1','ap-southeast-1'].includes(x)),'relay_group_mismatch');
 console.log('FBMN inventory '+JSON.stringify({existingProjects:Object.entries(existing).map(([name,id])=>({name,id})),existingDatabases:Object.keys(existing).map(name=>{const d=selectDb(databases,name);return {name,id:d.DbId,host:d.Hostname,group:d.group};}),roles:roles.map(name=>({name,projectId:found[name]?.id??null})),relayDatabase:relayDb?{id:relayDb.DbId,host:relayDb.Hostname,group:relayDb.group}:null,firebaseValidateOnly:true}));
 const dir=mkdtempSync(join(tmpdir(),'fbmn-platform-'));
 try{
  mkdirSync(join(dir,'home'));
  const base={PATH:env.PATH,HOME:join(dir,'home'),TMPDIR:dir,CI:'true',NO_COLOR:'1'};
  const cli=platformCliPath(env.RUNNER_TEMP);
  const call=(args,extra={})=>spawnSync('bun',[cli,...args],{cwd:dir,env:{...base,PRISMA_SERVICE_TOKEN:pt,PRISMA_WORKSPACE_ID:workspace,...extra},encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});
  const read=(args,phase)=>rows(cliResult(call(args),phase),phase);
  const mutate=(args,extra={})=>{const r=call(args,extra);need(r.status===0,'prisma_mutation_failed');};
  async function saveReceipt(name,value){
   const current=await readReceipt();
   need(JSON.stringify(current)===JSON.stringify(receipts),'role_receipt_changed');
   const next={...receipts,[name]:value},raw=JSON.stringify(next);
   const r=spawnSync('gh',['variable','set',receiptName,'--repo',repo,'--env',environment,'--body',raw],{cwd:dir,env:{...base,GH_TOKEN:gt,GH_HOST:'github.com'},encoding:'utf8',timeout:30000,maxBuffer:65536});
   need(r.status===0,'github_receipt_write_failed');
   const after=await readReceipt();need(JSON.stringify(after)===raw,'github_receipt_readback_failed');receipts=after;
  }
  const vars=(id,role='production')=>read(['project','env','list','--project',id,'--role',role,'--json'],'variables');
  const branchList=id=>read(['branch','list','--project',id,'--json'],'branches');
  const serviceList=id=>read(['service','list','--project',id,'--branch','main','--json'],'services');
  function inspectRole(p,name){
   const branches=branchList(p.id);
   need(branches.length<=1&&branches.every(b=>b.name==='main'&&b.role==='production'&&/^br_[a-z0-9]+$/.test(b.id)),'role_branch_conflict');
   const services=branches.length?serviceList(p.id):[];
   need(services.length<=1&&services.every(s=>s.name===name&&/^cps_[a-z0-9]+$/.test(s.id)&&s.region===region),'role_service_conflict');
   for(const service of services){
    if(service.liveVersionId==null)need(service.liveUrl==null,'role_service_conflict');
    else{
     const record=receipts[name];
     need(record&&canonical(record.projectId)===canonical(p.id)&&record.branchId===branches[0].id&&record.serviceId===service.id&&record.deploymentId===service.liveVersionId,'role_already_live_needs_adoption');
     publicOrigin(service.liveUrl);
    }
   }
   const allowed=name==='fbmn-resolver'?resolverVars:relayVars;
   const present=roleVariables(vars(p.id),allowed);
   need(vars(p.id,'preview').length===0,'role_preview_variables_conflict');
   return {branches,services,present};
  }
  const inspected=Object.fromEntries(roles.filter(n=>found[n]).map(n=>[n,inspectRole(found[n],n)]));
  // Do not generate a replacement when preexisting provider configuration
  // might have a different key. Every generated value is retained in the
  // protected environment BEFORE any dependent provider write.
  const existingControlVars=new Set(vars('proj_'+existing['fbmn-control']).map(x=>x.name??x.key));
  const existingOrderVars=new Set(vars('proj_'+existing['fbmn-order']).map(x=>x.name??x.key));
  const neededKeys={
   FBMN_RESOLVER_LOOKUP_KEY:inspected['fbmn-resolver']?.present.has('FBMN_RESOLVER_LOOKUP_KEY')||existingControlVars.has('FBMN_RESOLVER_LOOKUP_KEY'),
   FBMN_RELAY_WRAP_KEY:inspected['fbmn-relay']?.present.has('FBMN_RELAY_WRAP_KEY'),
   FBMN_FIRST_NPP_RELAY_TOKEN:inspected['fbmn-relay']?.present.has('FBMN_RELAY_SCOPES_JSON')||existingOrderVars.has('FBMN_CUSTOMER_RELAY_TOKEN'),
   FBMN_RELAY_DB_AUTH_TOKEN:inspected['fbmn-relay']?.present.has('FBMN_RELAY_DB_AUTH_TOKEN')
  };
  for(const k of durable){need(!neededKeys[k]||names.has(k),'existing_credential_requires_adoption');if(names.has(k))need(k==='FBMN_RELAY_DB_AUTH_TOKEN'?validToken(env[k]):validSecret(env[k]),'durable_secret_unavailable');else need(!env[k],'secret_inventory_mismatch');}
  async function retain(k,value){
   need(durable.includes(k)&&!names.has(k),'secret_overwrite_refused');
   const current=await listSecrets(gt);need(!current.has(k),'secret_overwrite_refused');
   const r=spawnSync('gh',['secret','set',k,'--repo',repo,'--env',environment],{cwd:dir,env:{...base,GH_TOKEN:gt,GH_HOST:'github.com'},input:value,encoding:'utf8',timeout:30000,maxBuffer:65536});
   need(r.status===0,'github_secret_write_failed');need((await listSecrets(gt)).has(k),'github_secret_readback_failed');
   names.add(k);env[k]=value;
  }
  for(const k of durable.filter(k=>k!=='FBMN_RELAY_DB_AUTH_TOKEN'))if(!names.has(k))await retain(k,fresh());
  let db=relayDb;
  if(!db){
   need(!names.has('FBMN_RELAY_DB_AUTH_TOKEN'),'relay_db_identity_unknown');
   await verifyMainCi(env,'fbmn-control');
   await request(tursoBase,'/databases',tt,'POST',{name:'fbmn-relay',group:controlDb.group});
   // Provider creation may be eventually consistent; GET only, never retry POST.
   for(let i=0;i<12&&!db;i++){db=selectDb(await listDb(tt),'fbmn-relay',true);if(!db)await sleep(2000);}
   need(db,'relay_database_readback_failed');
  }
  need(db.Hostname===relayHost&&!Object.keys(existing).some(n=>selectDb(databases,n).DbId===db.DbId),'relay_database_alias');
  if(!names.has('FBMN_RELAY_DB_AUTH_TOKEN')){
   const token=(await request(tursoBase,'/databases/fbmn-relay/auth/tokens?authorization=full-access',tt,'POST',{})).jwt;
   need(validToken(token),'relay_token_invalid');await retain('FBMN_RELAY_DB_AUTH_TOKEN',token);
  }
  const relayPackage=resolve(env.RUNNER_TEMP,'fbmn-production-api','relay');
  const require=createRequire(join(relayPackage,'package.json'));
  const dbClient=require('@libsql/client/web').createClient({url:'libsql://'+relayHost,authToken:env.FBMN_RELAY_DB_AUTH_TOKEN});
  try{const result=await dbClient.execute('SELECT count(*) AS n FROM sqlite_schema');
   const count=Number(result.rows[0]?.n);
   if(count!==0){
    // Recover a failed first deployment that initialized exactly the reviewed
    // schema but never served traffic. Never migrate an adopted database.
    const wanted=JSON.parse(readFileSync(join(relayPackage,'schema.json'),'utf8')).schema;
    need(Array.isArray(wanted)&&wanted.every(x=>['table','index'].includes(x.type)&&/^relay_[a-z_]+$/.test(x.name)),'relay_schema_refused');
    const actual=(await dbClient.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE substr(name,1,7) != 'sqlite_' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END,name")).rows.map(({type,name,tbl_name,sql})=>({type,name,tbl_name,sql}));
    need(JSON.stringify(actual)===JSON.stringify(wanted),'relay_database_not_empty_requires_adoption');
    for(const table of wanted.filter(x=>x.type==='table'))need(Number((await dbClient.execute('SELECT count(*) AS n FROM '+table.name)).rows[0]?.n)===0,'relay_database_not_empty_requires_adoption');
   }}
  finally{dbClient.close();}
  const {ComputeClient,PreBuilt}=await import('@prisma/compute-sdk');
  const {createManagementApiClient}=await import('@prisma/management-api-sdk');
  const sdk=new ComputeClient(createManagementApiClient({token:pt}));
  const result={sourceSha:env.GITHUB_SHA,relayDatabase:{id:db.DbId,host:db.Hostname,group:db.group},roles:{}};
  const values={
   'fbmn-resolver':{FBMN_RESOLVER_LOOKUP_KEY:env.FBMN_RESOLVER_LOOKUP_KEY},
   'fbmn-relay':{FBMN_RELAY_DB_URL:'libsql://'+relayHost,FBMN_RELAY_DB_AUTH_TOKEN:env.FBMN_RELAY_DB_AUTH_TOKEN,
     FBMN_RELAY_WRAP_KEY:env.FBMN_RELAY_WRAP_KEY,FBMN_RELAY_SCOPES_JSON:JSON.stringify([{instanceId:'fbmn-order',credentialHash:digest(env.FBMN_FIRST_NPP_RELAY_TOKEN)}]),FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT:env.FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT}
  };
  async function addVars(id,desired,allowed){
   const before=roleVariables(vars(id),allowed);
   for(const [k,v] of Object.entries(desired))if(!before.has(k))mutate(['project','env','add',k,'--project',id,'--role','production','--json'],{[k]:v});
   const after=roleVariables(vars(id),allowed);need(Object.keys(desired).every(k=>after.has(k)),'role_variables_readback_failed');
  }
  async function probe(origin,name){
   const get=async path=>fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(5000),cache:'no-store'});
   const post=async(path,body)=>fetch(origin+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
   for(let i=0;i<25;i++){
    try{
     const health=await get('/health');const h=health.ok?await health.json():null;
     if(!health.ok)await health.body?.cancel();
     if(h?.ok===true){
      const admin=await post('/admin/v1/list',{});const blocked=admin.status===404;await admin.body?.cancel();
      if(blocked&&name==='fbmn-relay'){
       const ready=await get('/readyz'),v=ready.ok?await ready.json():null;if(!ready.ok)await ready.body?.cancel();
       const auth=await post('/v1/relay/register',{}),denied=auth.status===401;await auth.body?.cancel();if(v?.status==='ready'&&denied)return;
      }else if(blocked&&name==='fbmn-resolver'){
       const invitation=await get('/npp/FBMN-COMMISSIONING'),html=invitation.ok?await invitation.text():'';
       if(!invitation.ok)await invitation.body?.cancel();
       const invalid=await post('/api/v1/resolve',{}),denied=invalid.status===400;await invalid.body?.cancel();
       if(invitation.status===200&&html.includes('FBMN Order')&&denied)return;
      }
     }
    }catch{}
    await sleep(2000);
   }
   throw Error('role_readiness_unverified');
  }
  for(const name of roles){
   await verifyMainCi(env,'fbmn-control');
   let p=selectProject(await listProjects(pt),name,true);
   if(!p){
    // Explicit no-Postgres creation: Relay uses only its dedicated Turso DB.
    await request(prismaBase,'/projects',pt,'POST',{name,logicalId:name,region,workspaceId:workspace,createDatabase:false});
    for(let i=0;i<12&&!p;i++){p=selectProject(await listProjects(pt),name,true);if(!p)await sleep(2000);}
    need(p,'project_readback_failed');
   }
   let state=inspectRole(p,name);
   if(!state.services.length){
    // If no branch exists, main is the FIRST branch, hence production. No
    // other branch is created or selected. Recheck exact role after create.
    mutate(['service','create',name,'--project',p.id,'--branch','main','--region',region,'--json']);
    state=inspectRole(p,name);
   }
   need(state.branches.length===1&&state.services.length===1,'role_service_readback_failed');
   const service=state.services[0],branch=state.branches[0];
   const app=await sdk.showApp({appId:service.id});
   need(app.isOk()&&app.value.id===service.id&&canonical(app.value.projectId)===canonical(p.id)&&app.value.name===name&&app.value.region===region&&(app.value.latestDeploymentId??null)===(service.liveVersionId??null),'role_service_identity_mismatch');
   if(service.liveVersionId!=null){
    need(Object.keys(values[name]).every(k=>state.present.has(k)),'role_variables_readback_failed');
    const origin=publicOrigin(app.value.appEndpointDomain);need(origin===publicOrigin(service.liveUrl),'role_live_readback_failed');
    await probe(origin,name);
    result.roles[name]={projectId:p.id,branchId:branch.id,serviceId:service.id,deploymentId:service.liveVersionId,origin,ready:true};
    console.log('FBMN role reused '+JSON.stringify({name,...result.roles[name]}));
    continue;
   }
   const history=await sdk.listDeployments({appId:service.id});need(history.isOk()&&history.value.every(x=>x.status==='stopped'),'role_version_conflict');
   await addVars(p.id,values[name],name==='fbmn-resolver'?resolverVars:relayVars);
   const appPath=resolve(env.RUNNER_TEMP,'fbmn-production-api',name==='fbmn-resolver'?'resolver':'relay');
   const deploy=await sdk.deploy({appId:service.id,strategy:new PreBuilt({appPath,entrypoint:'index.mjs'}),portMapping:{http:8080},skipPromote:true,timeoutSeconds:180,signal:AbortSignal.timeout(240000)});
   need(deploy.isOk(),'role_deploy_failed');
   const v=deploy.value,id=v.deploymentId;
   need(v.appId===service.id&&canonical(v.projectId)===canonical(p.id)&&v.appName===name&&v.region===region&&v.promoted===false&&/^cpv_[a-z0-9]+$/.test(id),'role_deployment_identity_mismatch');
   console.log('FBMN role version '+JSON.stringify({name,projectId:p.id,branchId:branch.id,serviceId:service.id,deploymentId:id}));
   let promoting=false;
   try{
    const detail=await sdk.showDeployment({deploymentId:id});
    need(detail.isOk()&&detail.value.id===id&&detail.value.serviceId===service.id&&publicOrigin(detail.value.previewDomain)===publicOrigin(v.deploymentEndpointDomain),'role_deployment_identity_mismatch');
    await probe(publicOrigin(v.deploymentEndpointDomain),name);
    await verifyMainCi(env,'fbmn-control');
    const before=await sdk.showApp({appId:service.id});
    need(before.isOk()&&before.value.latestDeploymentId==null&&canonical(before.value.projectId)===canonical(p.id),'role_version_conflict');
    await saveReceipt(name,{name,sourceSha:env.GITHUB_SHA,projectId:p.id,branchId:branch.id,serviceId:service.id,deploymentId:id});
    promoting=true;const promoted=await sdk.promote({appId:service.id,deploymentId:id,timeoutSeconds:120,signal:AbortSignal.timeout(150000)});
    need(promoted.isOk(),'role_promotion_unknown');
    const live=await sdk.showApp({appId:service.id});
    need(live.isOk()&&live.value.latestDeploymentId===id&&canonical(live.value.projectId)===canonical(p.id)&&live.value.id===service.id,'role_live_readback_failed');
    const origin=publicOrigin(live.value.appEndpointDomain);await probe(origin,name);
    result.roles[name]={projectId:p.id,branchId:branch.id,serviceId:service.id,deploymentId:id,origin,ready:true};
    console.log('FBMN role live '+JSON.stringify({name,...result.roles[name]}));
   }catch(e){if(!promoting)await stopOwnedVersion(sdk,id,service.id,{expectedLive:null});throw e;}
  }
  need(result.roles['fbmn-resolver'].origin!==result.roles['fbmn-relay'].origin,'role_origin_alias');
  // Add only needed new variables to the already-pinned projects. Values
  // remain scoped to the relevant runtime. Existing values are never replaced.
  async function addToExisting(name,desired){
   const p=selectProject(await listProjects(pt),name),before=new Set(vars(p.id).map(x=>x.name??x.key));
   for(const [k,v] of Object.entries(desired))if(!before.has(k))mutate(['project','env','add',k,'--project',p.id,'--role','production','--json'],{[k]:v});
   const after=new Set(vars(p.id).map(x=>x.name??x.key));need(Object.keys(desired).every(k=>after.has(k)),'role_variables_readback_failed');
  }
  await addToExisting('fbmn-control',{FBMN_RESOLVER_LOOKUP_KEY:env.FBMN_RESOLVER_LOOKUP_KEY,FBMN_LINK_ORIGIN:result.roles['fbmn-resolver'].origin});
  await addToExisting('fbmn-order',{FBMN_CUSTOMER_RELAY_TOKEN:env.FBMN_FIRST_NPP_RELAY_TOKEN,FBMN_CUSTOMER_RELAY_ORIGIN:result.roles['fbmn-relay'].origin});
  console.log('FBMN platform provisioned '+JSON.stringify({...result,controlBusinessEnabled:false,orderBusinessEnabled:false,firebaseValidateOnly:true}));
  if(env.GITHUB_STEP_SUMMARY)appendFileSync(env.GITHUB_STEP_SUMMARY,'# FBMN isolated platform roles\n\n```json\n'+JSON.stringify(result,null,2)+'\n```\n');
 }finally{rmSync(dir,{recursive:true,force:true});}
}
const safe=/^(?:[a-z_]+_(?:http_)?[0-9]{3}|[a-z][a-z0-9_]{1,90})$/;
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main(process.env).catch(e=>{
 // All provider responses and child output remain private. Only fixed errors.
 const code=typeof e?.message==='string'&&safe.test(e.message)&&/^(?:untrusted_context|(?:project|existing|database|relay|role|firebase|prisma|turso|github|provider|provision|invalid|inventory|durable|secret|main|version|ci)_)/.test(e.message)?e.message:'provision_failed';
 console.error('FBMN platform provision stopped: '+code);process.exitCode=1;
});
