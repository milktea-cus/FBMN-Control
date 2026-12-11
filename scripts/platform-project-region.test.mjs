import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {selectProject,verifyExistingServices} from './platform-provision.mjs';
import {pinFor} from './prisma-service-prepare.mjs';
const workspace={id:'wksp_www1zvqhcflbnjgrtfvr7yrz'};
const names=['fbmn-control','fbmn-order'];
const projects=()=>names.map(name=>({name,id:'proj_'+pinFor(name).id,logicalId:name,workspace,defaultRegion:null}));
const services=()=>Object.fromEntries(names.map(name=>{
 const pin=pinFor(name);
 return [pin.serviceId,{id:pin.serviceId,name,projectId:'proj_'+pin.id,region:'ap-southeast-1'}];
}));
function sdkFor(records,seen=[]){
 return {showApp:async({appId})=>{seen.push(appId);return {isOk:()=>Object.hasOwn(records,appId),value:records[appId]};}};
}

test('existing project default is not the explicit region of its pinned service',async()=>{
 for(const defaultRegion of [undefined,null,'us-east-1','ap-southeast-1']){
  const inventory=projects().map(p=>({...p,defaultRegion})),seen=[];
  if(defaultRegion===undefined)for(const p of inventory)delete p.defaultRegion;
  const proof=await verifyExistingServices(inventory,sdkFor(services(),seen));
  assert.deepEqual(seen,names.map(name=>pinFor(name).serviceId));
  assert.deepEqual(proof,names.map(name=>({name,projectId:'proj_'+pinFor(name).id,
   serviceId:pinFor(name).serviceId,serviceRegion:'ap-southeast-1',projectDefaultRegion:defaultRegion??'unset'})));
  for(const p of inventory)assert.equal(selectProject(inventory,p.name),p);
 }
});

test('wrong actual Compute region is rejected even when project default is Singapore',async()=>{
 for(const name of names)for(const region of [undefined,null,'us-east-1','eu-west-3',{id:'ap-southeast-1'}]){
  const inventory=projects().map(p=>({...p,defaultRegion:'ap-southeast-1'})),records=services();
  records[pinFor(name).serviceId].region=region;
  await assert.rejects(()=>verifyExistingServices(inventory,sdkFor(records)),/existing_service_region_mismatch/);
 }
});

test('service readback keeps exact service, project and name pins',async()=>{
 for(const name of names)for(const patch of [{id:'cps_other'},{projectId:'proj_aaaaaaaaaaaaaaaaaaaa'},
  {projectId:'proj_'+pinFor(name==='fbmn-control'?'fbmn-order':'fbmn-control').id},{name:'other'}]){
  const records=services();Object.assign(records[pinFor(name).serviceId],patch);
  await assert.rejects(()=>verifyExistingServices(projects(),sdkFor(records)),/existing_service_identity_mismatch/);
 }
 const records=services();delete records[pinFor('fbmn-order').serviceId];
 await assert.rejects(()=>verifyExistingServices(projects(),sdkFor(records)),/existing_service_read_failed/);
});

test('existing workspace, exact name and project ID checks are unchanged',()=>{
 const p=projects()[0];
 assert.throws(()=>selectProject([{...p,workspace:{id:'wksp_aaaaaaaaaaaaaaaaaaaa'}}],p.name),/existing_project_missing/);
 assert.throws(()=>selectProject([{...p,id:'proj_aaaaaaaaaaaaaaaaaaaa'}],p.name),/existing_project_mismatch/);
 assert.throws(()=>selectProject([{...p,name:'FBMN-Control'}],p.name),/project_name_mismatch/);
 assert.throws(()=>selectProject([{...p,id:'invalid'}],p.name),/project_id_invalid/);
 assert.throws(()=>selectProject([p,p],p.name),/project_ambiguous/);
});

test('new Resolver and Relay projects still require Singapore defaults and isolated IDs',()=>{
 for(const name of ['fbmn-resolver','fbmn-relay']){
  const p={name,id:'proj_aaaaaaaaaaaaaaaaaaaa',logicalId:name,workspace,defaultRegion:'ap-southeast-1'};
  assert.equal(selectProject([p],name,true),p);
  for(const defaultRegion of [undefined,null,'us-east-1'])
   assert.throws(()=>selectProject([{...p,defaultRegion}],name,true),/project_region_mismatch/);
  assert.throws(()=>selectProject([{...p,id:projects()[0].id}],name,true),/project_alias/);
 }
});

test('readback reports only public identity fields and runs before provider writes',async()=>{
 const inventory=projects().map(p=>({...p,privateField:'never-log-project-secret'})),records=services();
 for(const service of Object.values(records))service.privateField='never-log-service-secret';
 const proof=await verifyExistingServices(inventory,sdkFor(records));
 assert.ok(!JSON.stringify(proof).includes('never-log'));
 const source=readFileSync(new URL('./platform-provision.mjs',import.meta.url),'utf8');
 const verification=source.indexOf('await verifyExistingServices(projects,sdk)');
 const firstWrite=source.indexOf('await retain(k,fresh())');
 assert.ok(verification>=0&&firstWrite>verification);
});
