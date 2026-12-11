// Deploy the actual API into the same existing production service, never
// reinitialize Turso. First live origin only: current policy stays locked.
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
import {verifyInitialApiService} from './production-api-service.mjs';
const need=(ok:unknown,code:string)=>{if(!ok)throw Error(code);};
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
// Independently observed successful schema receipts and stopped versions.
const initialized={
 'fbmn-control':{id:'cpv_f3ieej0aiccnr5u5zmhejkhi',schema:'f94d5551748476e3079d4f23815332000de680d32a759fb73430ebb034bdaa1b'},
 'fbmn-order':{id:'cpv_q1jo8vhwwnkwxcotg6e22i62',schema:'33ee840fd3b00a0f568d51b8921e4161d11969c0fdb630295eb560bacdc477fd'}
};
const origin=(value:unknown)=>{
 need(typeof value==='string','deployment_origin_invalid');
 const raw=value as string,u=new URL(raw.startsWith('https://')?raw:'https://'+raw);
 need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&u.pathname==='/'&&
  /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(u.hostname)&&
  (u.hostname.endsWith('.prisma.build')||u.hostname.endsWith('.prisma.app')),'deployment_origin_invalid');
 return u.origin;
};
async function checkApi(endpoint:string,plan:any){
 for(let attempt=0;attempt<25;attempt++){
  try{
   const r=await fetch(endpoint+'/api/v1/commissioning',{redirect:'error',signal:AbortSignal.timeout(5000),cache:'no-store'});
   if(r.ok){
    const b=await r.json() as Record<string,unknown>;
    if(b.status==='ready'&&b.instance===plan.instance&&b.sourceSha===plan.sourceSha&&b.schemaSha256===plan.sha256&&b.businessEnabled===false){
     const ready=await fetch(endpoint+'/readyz',{redirect:'error',signal:AbortSignal.timeout(5000),cache:'no-store'});
     const denied=await fetch(endpoint+'/admin/v1/sign-in',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(5000)});
     await ready.body?.cancel();await denied.body?.cancel();
     if(ready.ok&&denied.status===503&&!denied.headers.has('set-cookie'))return;
    }
   }else await r.body?.cancel();
  }catch{/* No raw provider response or credentials in logs. */}
  await sleep(2000);
 }
 throw Error('api_readiness_unverified');
}
async function main(env:NodeJS.ProcessEnv){
 const name=context(env,undefined,'deploy-api'),pin=pinFor(name),baseline=initialized[name as keyof typeof initialized];
 await verifyMainCi(env,name);
 const plan=validatePlan(JSON.parse(readFileSync(join(env.RUNNER_TEMP!,'fbmn-first-schema-plan.json'),'utf8')));
 need(plan.instance===name&&plan.sourceSha===env.GITHUB_SHA&&plan.sha256===baseline.schema,'artifact_source_or_schema_mismatch');
 const proof=JSON.parse(readFileSync(join(env.RUNNER_TEMP!,'fbmn-first-schema-policy.json'),'utf8'));
 need(proof?.instance===name&&proof.sourceSha===env.GITHUB_SHA&&proof.operation==='deploy-api'&&proof.versionId===null&&proof.serviceId===pin.serviceId&&proof.productionAuthorized===false,'protected_policy_missing');
 const token=await credential(env,fetch,'deploy-api');
 const tmp=mkdtempSync(join(tmpdir(),'fbmn-api-cli-'));
 try{
  mkdirSync(join(tmp,'home'));
  const childEnv={PATH:env.PATH,HOME:join(tmp,'home'),TMPDIR:tmp,CI:'true',NO_COLOR:'1',PRISMA_SERVICE_TOKEN:token,PRISMA_WORKSPACE_ID:workspace};
  const cli=platformCliPath(env.RUNNER_TEMP);
  const read=(args:string[],phase:string)=>cliResult(spawnSync('bun',[cli,...args],{cwd:tmp,env:childEnv,encoding:'utf8',timeout:90000,maxBuffer:4*1024*1024}),phase);
  const verified=await prepare(name,read);
  const metadata=rows(read(['project','env','list','--project',verified.projectId,'--role','production','--json'],'productionVariables'),'variables');
  need(['DATABASE_URL','TURSO_AUTH_TOKEN'].every(n=>metadata.filter((x:any)=>(x.name??x.key)===n).length===1),'runtime_variables_missing');
  const sdk=new ComputeClient(createManagementApiClient({token}));
  const app=await sdk.showApp({appId:pin.serviceId});
  if(app.isErr())throw Error('service_detail_failed');
  const expectedService={id:pin.serviceId,projectId:verified.projectId,name,region:'ap-southeast-1'};
  verifyInitialApiService(app.value,expectedService);
  const versions=await sdk.listDeployments({appId:pin.serviceId});
  if(versions.isErr())throw Error('version_list_failed');
  need(versions.value.length===1&&versions.value[0].id===baseline.id&&versions.value[0].status==='stopped','unexpected_version_history');
  await verifyMainCi(env,name);
  console.log('FBMN production API deployment requested for '+pin.serviceId);
  const deployed=await sdk.deploy({appId:pin.serviceId,strategy:new PreBuilt({appPath:resolve(env.RUNNER_TEMP!,'fbmn-production-api'),entrypoint:'index.js'}),portMapping:{http:8080},skipPromote:true,timeoutSeconds:180,signal:AbortSignal.timeout(240000)});
  if(deployed.isErr())throw Error('deployment_result_unknown');
  const v=deployed.value;
  need(v.appId===pin.serviceId&&v.projectId===verified.projectId&&v.appName===name&&v.region==='ap-southeast-1'&&v.promoted===false&&v.appEndpointDomain===null&&typeof v.deploymentId==='string'&&/^cpv_[a-z0-9]+$/.test(v.deploymentId),'deployment_identity_mismatch');
  const id=v.deploymentId;
  console.log('FBMN production API version '+id);
  let promotionRequested=false;
  try{
   const detail=await sdk.showDeployment({deploymentId:id});
   need(detail.isOk()&&detail.value.id===id&&detail.value.serviceId===pin.serviceId,'version_ownership_mismatch');
   if(detail.isErr())throw Error('version_ownership_mismatch');
   const endpoint=origin(v.deploymentEndpointDomain);
   need(origin(detail.value.previewDomain)===endpoint,'version_origin_mismatch');
   await checkApi(endpoint,plan);
   await verifyMainCi(env,name);
   const before=await sdk.showApp({appId:pin.serviceId});
   if(before.isErr())throw Error('service_detail_failed');
   verifyInitialApiService(before.value,expectedService);
   promotionRequested=true;
   const promoted=await sdk.promote({appId:pin.serviceId,deploymentId:id,timeoutSeconds:120,signal:AbortSignal.timeout(150000)});
   if(promoted.isErr())throw Error('promotion_result_unknown');
   const live=await sdk.showApp({appId:pin.serviceId});
   if(live.isErr())throw Error('live_readback_failed');
   need(live.value.id===pin.serviceId&&live.value.latestDeploymentId===id,'live_readback_failed');
   const apiOrigin=origin(live.value.appEndpointDomain);
   await checkApi(apiOrigin,plan);
   console.log('FBMN production API live '+JSON.stringify({repository:env.GITHUB_REPOSITORY,sourceSha:env.GITHUB_SHA,projectId:verified.projectId,branchId:verified.branchId,serviceId:pin.serviceId,deploymentId:id,apiOrigin,schemaSha256:plan.sha256,businessEnabled:false,applicationDeployed:true}));
  }catch(error){
   // Do not stop an ambiguous promotion, which may already be live. All
   // versions of this artifact deny business routes and never write data.
   if(!promotionRequested)await stopOwnedVersion(sdk,id,pin.serviceId);
   throw error;
  }
 }finally{rmSync(tmp,{recursive:true,force:true});}
}
const safe=new Set(['artifact_source_or_schema_mismatch','protected_policy_missing','runtime_variables_missing','service_detail_failed','service_id_mismatch','service_project_mismatch','service_name_mismatch','service_region_mismatch','version_list_failed','unexpected_version_history','deployment_result_unknown','deployment_identity_mismatch','version_ownership_mismatch','version_origin_mismatch','deployment_origin_invalid','api_readiness_unverified','unexpected_live_version','promotion_result_unknown','live_readback_failed','version_stop_refused','version_stop_failed','version_stop_unverified','main_ci_not_green','main_advanced','untrusted_context']);
main(process.env).catch((error:unknown)=>{const code=error instanceof Error?error.message:'';console.error('FBMN production API stopped: '+(safe.has(code)?code:'provider_or_contract_failed'));process.exitCode=1;});
