// Register only the canonical production API service ahead of its first deploy.
// No application deployment, project/branch creation, variable reads or DB access.
import {mkdirSync,mkdtempSync,rmSync,appendFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {context,credential,cliResult,rows,targets,workspace,platformCliPath} from './prisma-inventory.mjs';

const region='ap-southeast-1';
const pins=Object.freeze({
  'fbmn-order':Object.freeze({id:'ljz0slruw02mndemnp92loz2',branchId:'br_c5eg52n7lrgl7agez14ha8b2',ci:['FBMN CI']}),
  'fbmn-control':Object.freeze({id:'efbzvt9xba8c7om7od49smet',branchId:'br_mu4m6xpa8cohr6nwfzv36oz5',ci:['FBMN Control CI','Order-Control integration']}),
});
const require=(ok,code)=>{if(!ok)throw Error(code);};
const idOf=value=>typeof value==='string'?value.replace(/^proj_/,''):null;
export function pinFor(name){require(Object.hasOwn(pins,name),'unknown_project');return pins[name];}
export function verifyProject(raw,name){
  const pin=pinFor(name),[project]=targets(raw,[name]);
  require(idOf(project.id)===pin.id,'project_id_mismatch');
  return project.id;
}
export function verifyBranch(raw,name){
  const pin=pinFor(name),branches=rows(raw,'branches'),matches=branches.filter(b=>b?.name==='main');
  require(matches.length===1&&matches[0].id===pin.branchId&&matches[0].role==='production','production_branch_mismatch');
}
export function serviceRecord(service,name){
  require(service&&service.name===name&&typeof service.id==='string'&&/^svc_[a-zA-Z0-9_-]{1,80}$/.test(service.id)&&
    service.region===region&&service.liveVersionId===null&&service.liveUrl===null,'service_conflict_or_live');
  return {id:service.id,name,region};
}
export function existingService(raw,name){
  const services=rows(raw,'services');
  // Refuse to mutate a project already containing unrelated or live services.
  require(services.length<=1,'service_inventory_conflict');
  return services.length?serviceRecord(services[0],name):null;
}
export async function prepare(name,read){
  const project=verifyProject(await read(['project','list','--json'],'projects'),name);
  const branchArgs=['branch','list','--project',project,'--json'];
  const serviceArgs=['service','list','--project',project,'--branch','main','--json'];
  verifyBranch(await read(branchArgs,'branches'),name);
  const before=existingService(await read(serviceArgs,'services'),name);
  let service=before;
  if(!service){
    // The upstream CLI can create an unlisted branch, so check its exact
    // production identity before the sole allowed mutation. No automatic retry.
    const result=(await read(['service','create',name,'--project',project,'--branch','main','--region',region,'--json'],'services')).result;
    require(idOf(result?.projectId)===pinFor(name).id&&result.branch==='main'&&typeof result.existing==='boolean','create_result_mismatch');
    service=serviceRecord(result.service,name);
  }
  verifyBranch(await read(branchArgs,'branches'),name);
  const after=existingService(await read(serviceArgs,'services'),name);
  require(after&&after.id===service.id,'service_readback_mismatch');
  return {projectId:project,branch:'main',branchId:pinFor(name).branchId,service:after,
    alreadyPresent:!!before,productionAuthorized:false,applicationDeployed:false,databaseInspected:false};
}
export async function verifyMainCi(env,name,request=fetch){
  const root='https://api.github.com/repos/'+env.GITHUB_REPOSITORY;
  require(!!env.GH_TOKEN,'github_token_missing');
  async function get(path){
    const response=await request(root+path,{redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+env.GH_TOKEN,Accept:'application/vnd.github+json'}});
    require(response.ok,'github_read_failed');
    return response.json();
  }
  const main=await get('/branches/main');
  require(main?.commit?.sha===env.GITHUB_SHA,'main_advanced');
  const result=await get('/actions/runs?head_sha='+env.GITHUB_SHA+'&event=push&per_page=100');
  require(Array.isArray(result?.workflow_runs),'ci_read_failed');
  for(const nameOfCi of pinFor(name).ci){
    const runs=result.workflow_runs.filter(r=>r.name===nameOfCi&&r.head_sha===env.GITHUB_SHA&&r.event==='push'&&r.head_branch==='main')
      .sort((a,b)=>b.id-a.id);
    require(runs.length&&runs[0].status==='completed'&&runs[0].conclusion==='success','main_ci_not_green');
  }
}
async function main(env){
  const name=context(env,undefined,'prepare-service');
  await verifyMainCi(env,name);
  const token=await credential(env,fetch,'prepare-service');
  const dir=mkdtempSync(join(tmpdir(),'fbmn-prisma-prepare-'));
  try{
    mkdirSync(join(dir,'home'));
    const childEnv={PATH:env.PATH,HOME:join(dir,'home'),TMPDIR:dir,CI:'true',NO_COLOR:'1',PRISMA_SERVICE_TOKEN:token,PRISMA_WORKSPACE_ID:workspace};
    const cli=platformCliPath(env.RUNNER_TEMP);
    const read=(args,phase)=>cliResult(spawnSync('bun',[cli,...args],{cwd:dir,env:childEnv,encoding:'utf8',timeout:90000,maxBuffer:4*1024*1024}),phase);
    const report=await prepare(name,read);
    const output=JSON.stringify({...report,repository:env.GITHUB_REPOSITORY,sourceSha:env.GITHUB_SHA},null,2);
    console.log(output);
    if(env.GITHUB_STEP_SUMMARY)appendFileSync(env.GITHUB_STEP_SUMMARY,'# FBMN production service registration\n\nNo deployment, DB connection or release.\n\n```json\n'+output+'\n```\n');
  }finally{rmSync(dir,{recursive:true,force:true});}
}
const safe=new Set(['unknown_project','project_id_mismatch','production_branch_mismatch','service_conflict_or_live','service_inventory_conflict',
  'create_result_mismatch','service_readback_mismatch','github_token_missing','github_read_failed','main_advanced','ci_read_failed','main_ci_not_green','untrusted_context']);
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main(process.env).catch(error=>{
    // Provider response/CLI errors are not printed. Inspect existing state
    // before any fresh attempt if a create response was lost.
    console.error('FBMN service registration stopped: '+(safe.has(error?.message)?error.message:'provider_or_contract_failed'));
    process.exitCode=1;
  });
}
