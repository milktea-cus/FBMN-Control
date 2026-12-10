import assert from 'node:assert/strict';
import {test} from 'node:test';
import {context} from './prisma-inventory.mjs';
import {prepare,verifyMainCi} from './prisma-service-prepare.mjs';

const name='fbmn-control',project='proj_efbzvt9xba8c7om7od49smet',branch='br_mu4m6xpa8cohr6nwfzv36oz5';
const service={id:'svc_fixture',name,region:'ap-southeast-1',liveVersionId:null,liveUrl:null};
const result=x=>({ok:true,result:x});
function harness({initial=[],branches=[{id:branch,name:'main',role:'production'}],projectId=project,created=service,after=created}={}){
  const calls=[];let createdOnce=false;
  const read=async args=>{
    calls.push(args);
    if(args[0]==='project')return result({items:[{id:projectId,name}]});
    if(args[0]==='branch')return result({branches});
    if(args[1]==='list')return result({services:createdOnce?[after]:initial});
    if(args[1]==='create'){createdOnce=true;return result({projectId,branch:'main',service:created,existing:false});}
    throw Error('unexpected command');
  };
  return {calls,read};
}
test('creates exactly one fixed main service and reads it back; rerun with existing service is read-only',async()=>{
  const h=harness(),r=await prepare(name,h.read);
  assert.deepEqual(r.service,{id:service.id,name,region:'ap-southeast-1'});
  assert.equal(r.applicationDeployed,false);assert.equal(r.databaseInspected,false);
  assert.deepEqual(h.calls.filter(x=>x[1]==='create'),[['service','create',name,'--project',project,'--branch','main','--region','ap-southeast-1','--json']]);
  const existing=harness({initial:[service]});
  assert.equal((await prepare(name,existing.read)).alreadyPresent,true);
  assert.equal(existing.calls.filter(x=>x[1]==='create').length,0);
});
test('wrong or missing production branch, foreign project, unrelated/live service never cause writes',async()=>{
  for(const options of [{branches:[]},{branches:[{id:branch,name:'main',role:'preview'}]},
    {branches:[{id:'br_other',name:'main',role:'production'}]},{projectId:'proj_'+'a'.repeat(24)},
    {initial:[{...service,name:'other'}]},{initial:[{...service,liveUrl:'https://live.example'}]},{initial:[{...service,liveVersionId:'dep_1'}]},
    {initial:[{...service,region:'us-east-1'}]},{initial:[service,service]}]){
    const h=harness(options);
    await assert.rejects(()=>prepare(name,h.read));assert.equal(h.calls.filter(x=>x[1]==='create').length,0);
  }
});
test('ambiguous create result or mismatched readback fails without retry',async()=>{
  const h=harness({after:{...service,id:'svc_different'}});
  await assert.rejects(()=>prepare(name,h.read),/service_readback_mismatch/);
  assert.equal(h.calls.filter(x=>x[1]==='create').length,1);
});
test('mutation command needs exact SHA, human actor, main, first attempt; read-only comment cannot mutate',()=>{
  const env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',GITHUB_REPOSITORY_OWNER_ID:'301684921',GITHUB_ACTOR_ID:'301684921',GITHUB_EVENT_NAME:'issue_comment',GITHUB_REF:'refs/heads/main',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ATTEMPT:'1'};
  const user={id:301684921,type:'User'};
  const event={action:'created',repository:{id:1489891113,full_name:env.GITHUB_REPOSITORY,default_branch:'main'},issue:{number:12},sender:user,comment:{user,body:'/prepare fbmn api-service '+env.GITHUB_SHA}};
  assert.equal(context(env,event,'prepare-service'),name);
  for(const e of [{...env,GITHUB_RUN_ATTEMPT:'2'},{...env,GITHUB_EVENT_NAME:'workflow_dispatch'},{...env,GITHUB_REF:'refs/heads/other'},{...env,GITHUB_ACTOR_ID:'2'}])assert.throws(()=>context(e,event,'prepare-service'));
  assert.throws(()=>context(env,{...event,comment:{...event.comment,body:'/inspect fbmn providers '+env.GITHUB_SHA}},'prepare-service'));
  assert.throws(()=>context(env,event));
});
test('exact main and every required CI must be successful',async()=>{
  const env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_SHA:'a'.repeat(40),GH_TOKEN:'fixture'};
  const base={head_sha:env.GITHUB_SHA,event:'push',head_branch:'main',status:'completed',conclusion:'success'};
  const runs=[{...base,id:1,name:'FBMN Control CI'},{...base,id:2,name:'Order-Control integration'}];
  const request=(r,sha=env.GITHUB_SHA)=>async url=>Response.json(url.endsWith('/branches/main')?{commit:{sha}}:{workflow_runs:r});
  await verifyMainCi(env,name,request(runs));
  await assert.rejects(()=>verifyMainCi(env,name,request(runs,'b'.repeat(40))),/main_advanced/);
  await assert.rejects(()=>verifyMainCi(env,name,request(runs.slice(0,1))),/main_ci_not_green/);
  await assert.rejects(()=>verifyMainCi(env,name,request([...runs,{...runs[0],id:3,conclusion:'failure'}])),/main_ci_not_green/);
});
