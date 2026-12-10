// Uses the official, pinned SDK to deploy a version into an existing appId.
// Never passes projectId/appName creation options or writes envVars.
import {ComputeClient,PreBuilt} from '@prisma/compute-sdk';
import {createManagementApiClient} from '@prisma/management-api-sdk';
import {readFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {context,credential,cliResult,workspace,platformCliPath,rows} from './prisma-inventory.mjs';
import {prepare,pinFor,verifyMainCi} from './prisma-service-prepare.mjs';
import {validatePlan} from './first-schema-core.mjs';
import {stopOwnedVersion} from './first-schema-cleanup.mjs';
const need=(condition:unknown,code:string)=>{if(!condition)throw Error(code);};
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const origin=(value:unknown)=>{
 need(typeof value==='string','deployment_origin_invalid');
 const raw=value as string,u=new URL(raw.startsWith('https://')?raw:'https://'+raw);
 need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&u.pathname==='/'&&
  /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(u.hostname)&&
  (u.hostname.endsWith('.prisma.build')||u.hostname.endsWith('.prisma.app')),'deployment_origin_invalid');
 return u.origin;
};
const safeId=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(value);
async function main(env:NodeJS.ProcessEnv){
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH!,'utf8'));
 const command=event.comment?.body;
 const reconcile=typeof command==='string'&&command.startsWith('/turso reconcile ');
 const operation=reconcile?'reconcile-db':'bootstrap-db';
 const name=context(env,event,operation),pin=pinFor(name);
 const reconcileId=reconcile?command.slice(('/turso reconcile '+env.GITHUB_SHA+' ').length):null;
 await verifyMainCi(env,name);
 const plan=validatePlan(JSON.parse(readFileSync(join(env.RUNNER_TEMP!,'fbmn-first-schema-plan.json'),'utf8')));
 need(plan.instance===name&&plan.sourceSha===env.GITHUB_SHA,'artifact_source_mismatch');
 const proof=JSON.parse(readFileSync(join(env.RUNNER_TEMP!,'fbmn-first-schema-policy.json'),'utf8'));
 need(proof?.instance===name&&proof.sourceSha===env.GITHUB_SHA&&(proof.operation===(reconcile?'reconcile':'first-schema'))&&proof.versionId===reconcileId&&
   proof.serviceId===pin.serviceId&&proof.productionAuthorized===false,'protected_policy_missing');
 const token=await credential(env,fetch,operation);
 const temp=mkdtempSync(join(tmpdir(),'fbmn-schema-cli-'));
 try{
  mkdirSync(join(temp,'home'));
  const childEnv={PATH:env.PATH,HOME:join(temp,'home'),TMPDIR:temp,CI:'true',NO_COLOR:'1',PRISMA_SERVICE_TOKEN:token,PRISMA_WORKSPACE_ID:workspace};
  const cli=platformCliPath(env.RUNNER_TEMP);
  const read=(args:string[],phase:string)=>cliResult(spawnSync('bun',[cli,...args],{cwd:temp,env:childEnv,encoding:'utf8',timeout:90000,maxBuffer:4*1024*1024}),phase);
  const verified=await prepare(name,read);
  const metadata=rows(read(['project','env','list','--project',verified.projectId,'--role','production','--json'],'productionVariables'),'variables');
  need(['DATABASE_URL','TURSO_AUTH_TOKEN'].every(n=>metadata.filter((x:any)=>(x.name??x.key)===n).length===1),'runtime_variables_missing');
  const sdk=new ComputeClient(createManagementApiClient({token}));
  const existing=await sdk.showApp({appId:pin.serviceId});
  if(existing.isErr())throw Error('service_detail_failed');
  need(existing.value.id===pin.serviceId&&existing.value.projectId===verified.projectId&&existing.value.name===name&&existing.value.region==='ap-southeast-1'&&existing.value.latestDeploymentId==null,'service_detail_mismatch');
  const versions=await sdk.listDeployments({appId:pin.serviceId});
  if(versions.isErr())throw Error('version_list_failed');
  if(reconcile){
   // Explicit owner command names the exact provider version; never create
   // or restart anything during reconciliation.
   need(versions.value.some(item=>item.id===reconcileId),'version_ownership_mismatch');
   const detail=await sdk.showDeployment({deploymentId:reconcileId!});
   if(detail.isErr())throw Error('version_detail_failed');
   need(detail.value.id===reconcileId&&detail.value.serviceId===pin.serviceId,'version_ownership_mismatch');
   let receipt:unknown;
   try{
    if(detail.value.status==='running'&&detail.value.previewDomain){
     try{
      const endpoint=origin(detail.value.previewDomain);
      const response=await fetch(endpoint+'/healthz',{redirect:'error',signal:AbortSignal.timeout(5000),cache:'no-store'});
      if(response.ok){
       const data=await response.json() as Record<string,unknown>;
       if(data.status==='schema-ready'&&data.instance===name&&data.sourceSha===env.GITHUB_SHA&&data.schemaSha256===plan.sha256&&typeof data.initialized==='boolean'&&data.businessEnabled===false)
        receipt={status:data.status,instance:name,sourceSha:env.GITHUB_SHA,schemaSha256:plan.sha256,initialized:data.initialized,businessEnabled:false};
      }
     }catch{/* A stopped, older or unreachable version cannot prove schema. */}
    }
   }finally{await stopOwnedVersion(sdk,reconcileId,pin.serviceId);}
   console.log(JSON.stringify({repository:env.GITHUB_REPOSITORY,serviceId:pin.serviceId,deploymentId:reconcileId,
    versionStopped:true,schemaState:receipt?'VERIFIED':'UNKNOWN',...(receipt?{receipt}:{}),productionAuthorized:false}));
   return;
  }
  need(versions.value.length===0,'existing_version_requires_inspection');
  await verifyMainCi(env,name);
  console.log('FBMN first-schema deployment requested for '+pin.serviceId);
  const deployed=await sdk.deploy({
   appId:pin.serviceId,
   strategy:new PreBuilt({appPath:resolve(env.RUNNER_TEMP!,'fbmn-first-schema'),entrypoint:'index.js'}),
   portMapping:{http:8080},skipPromote:true,timeoutSeconds:180,signal:AbortSignal.timeout(240000)
  });
  // A lost response must not trigger a retry. The next command checks the
  // version list and fails closed until the existing version is inspected.
  if(deployed.isErr())throw Error('deployment_result_unknown');
  const v=deployed.value;
  need(v.appId===pin.serviceId&&v.projectId===verified.projectId&&v.appName===name&&v.region==='ap-southeast-1'&&v.promoted===false&&v.appEndpointDomain===null&&safeId(v.deploymentId),'deployment_identity_mismatch');
  const id=v.deploymentId;
  console.log('FBMN first-schema version '+id);
  let receipt:unknown;
  try{
   const detail=await sdk.showDeployment({deploymentId:id});
   if(detail.isErr())throw Error('version_detail_failed');
   need(detail.value.id===id&&detail.value.serviceId===pin.serviceId,'version_ownership_mismatch');
   const endpoint=origin(v.deploymentEndpointDomain);
   need(origin(detail.value.previewDomain)===endpoint,'version_origin_mismatch');
   for(let attempt=0;attempt<30;attempt++){
    try{
     const response=await fetch(endpoint+'/healthz',{redirect:'error',signal:AbortSignal.timeout(5000),cache:'no-store'});
     if(response.ok){
      const data=await response.json() as Record<string,unknown>;
      if(data.status==='schema-ready'&&data.instance===name&&data.sourceSha===env.GITHUB_SHA&&data.schemaSha256===plan.sha256&&typeof data.initialized==='boolean'&&data.businessEnabled===false){
       receipt={status:data.status,instance:name,sourceSha:env.GITHUB_SHA,schemaSha256:plan.sha256,initialized:data.initialized,businessEnabled:false};break;
      }
     }
    }catch{/* No response body, host or error is logged. */}
    await sleep(2000);
   }
   need(receipt,'schema_receipt_missing');
   console.log('FBMN first-schema receipt '+JSON.stringify(receipt));
  }finally{
   await stopOwnedVersion(sdk,id,pin.serviceId);
   console.log('FBMN first-schema version stopped '+id+'; schema receipt '+(receipt?'verified':'unknown'));
  }
  const final=await sdk.showApp({appId:pin.serviceId});
  need(final.isOk()&&final.value.latestDeploymentId==null,'unexpected_live_version');
  console.log(JSON.stringify({repository:env.GITHUB_REPOSITORY,projectId:verified.projectId,branchId:verified.branchId,serviceId:pin.serviceId,deploymentId:id,receipt,versionStopped:true,productionAuthorized:false,applicationDeployed:false}));
 }finally{rmSync(temp,{recursive:true,force:true});}
}
const codes=new Set(['protected_policy_missing','artifact_source_mismatch','runtime_variables_missing','service_detail_failed','service_detail_mismatch','version_list_failed','existing_version_requires_inspection','deployment_result_unknown','deployment_identity_mismatch','version_detail_failed','version_ownership_mismatch','version_origin_mismatch','deployment_origin_invalid','schema_receipt_missing','version_stop_refused','version_stop_failed','version_stop_unverified','unexpected_live_version','untrusted_context','main_ci_not_green','main_advanced']);
main(process.env).catch((error:unknown)=>{const message=error instanceof Error?error.message:'';console.error('FBMN first-schema stopped: '+(codes.has(message)?message:'provider_or_contract_failed'));process.exitCode=1;});
