import assert from 'node:assert/strict';
import {test} from 'node:test';
import {context} from './prisma-inventory.mjs';
import {prepare,verifyMainCi} from './prisma-service-prepare.mjs';

const name='fbmn-control',project='proj_efbzvt9xba8c7om7od49smet',branch='br_mu4m6xpa8cohr6nwfzv36oz5';
const service={id:'cps_rzkrr02qigc09kqiezhjf5lz',name,region:'ap-southeast-1',liveVersionId:null,liveUrl:null};
const result=x=>({ok:true,result:x});
function harness({initial=[service],branches=[{id:branch,name:'main',role:'production'}],projectId=project,after=initial,serviceName=name}={}){
  const calls=[];let lists=0;
  const read=async args=>{
    calls.push(args);
    if(args[0]==='project')return result({items:[{id:projectId,name:serviceName}]});
    if(args[0]==='branch')return result({branches});
    if(args[0]==='service'&&args[1]==='list')return result({services:lists++===0?initial:after});
    throw Error('unexpected mutation');
  };
  return {calls,read};
}
test('observed production cps_ identities verify without any new create',async()=>{
  for(const fixture of [
    {name,project,branch,service},
    {name:'fbmn-order',project:'proj_ljz0slruw02mndemnp92loz2',branch:'br_c5eg52n7lrgl7agez14ha8b2',
      service:{...service,id:'cps_mzp3zeom4lzm4lze5j4c71y3',name:'fbmn-order'}}
  ]){
    const h=harness({initial:[fixture.service],projectId:fixture.project,serviceName:fixture.name,
      branches:[{id:fixture.branch,name:'main',role:'production'}]});
    const r=await prepare(fixture.name,h.read);
    assert.deepEqual(r.service,{id:fixture.service.id,name:fixture.name,region:'ap-southeast-1'});
    assert.equal(r.alreadyPresent,true);assert.equal(r.applicationDeployed,false);assert.equal(r.databaseInspected,false);
    assert.ok(h.calls.every(x=>x[1]==='list'));
  }
});
test('missing/wrong/live/ambiguous service or production branch refuses without writes',async()=>{
  for(const options of [{initial:[]},{branches:[]},{branches:[{id:branch,name:'main',role:'preview'}]},
    {branches:[{id:'br_other',name:'main',role:'production'}]},{projectId:'proj_'+'a'.repeat(24)},
    {initial:[{...service,name:'other'}]},{initial:[{...service,id:'cps_mzp3zeom4lzm4lze5j4c71y3'}]},
    {initial:[{...service,id:'svc_fixture'}]},{initial:[{...service,liveUrl:'https://live.example'}]},
    {initial:[{...service,liveVersionId:'dep_1'}]},{initial:[{...service,liveVersionId:undefined}]},
    {initial:[{...service,region:'us-east-1'}]},{initial:[service,service]},
    {after:[{...service,id:'cps_changed'}]}]){
    const h=harness(options);
    await assert.rejects(()=>prepare(name,h.read));assert.ok(h.calls.every(x=>x[1]==='list'));
  }
});
test('service readback command needs exact SHA, human actor, main, first attempt',()=>{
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

test('auth update accepts only exact previously live Control version and origin',async()=>{
 const live={id:'cpv_fixture',origin:'https://control.prisma.build'};
 const current={...service,liveVersionId:live.id,liveUrl:live.origin};
 assert.equal((await prepare(name,harness({initial:[current]}).read,live)).service.id,service.id);
 for(const row of [service,{...current,liveVersionId:'cpv_other'},{...current,liveUrl:'https://other.prisma.build'}]){
   await assert.rejects(()=>prepare(name,harness({initial:[row]}).read,live));
 }
 await assert.rejects(()=>prepare(name,harness({initial:[current],after:[service]}).read,live));
});
