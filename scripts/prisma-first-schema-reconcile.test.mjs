import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reconcileVersion} from './prisma-first-schema-reconcile.mjs';
import {pinFor} from './prisma-service-prepare.mjs';
import {previousControl} from './production-api-service.mjs';
const name='fbmn-control',pin=pinFor(name),id='cpv_fixture';
const app={id:pin.serviceId,name,projectId:'proj_'+pin.id,region:{id:'ap-southeast-1'},branchId:pin.branchId,latestDeploymentId:null,appEndpointDomain:null};
const page=data=>({data,pagination:{hasMore:false,nextCursor:null}});
function fixture({firstDetailError=false,postStopReadError=false,foreignAfterStop=false,foreign=false,live=false,wrongBranch=false,stopped=false,predecessor=false,wrongOrigin=false,changeAfterInventory=false,target=id}={}){
 const calls=[];let reads=0,post=0,postReads=0;
 const appRow={...app,latestDeploymentId:predecessor?previousControl.id:live?id:null,appEndpointDomain:predecessor?(wrongOrigin?'other.prisma.build':previousControl.origin):live?'example.prisma.app':null};
 const deployment=()=>({id:target,serviceId:(foreign||(foreignAfterStop&&post))?'cps_other':pin.serviceId,status:stopped||post?'stopped':'running'});
 const request=async(url,init)=>{
  const u=new URL(url);
  assert.equal(u.origin,'https://api.prisma.io');assert.equal(init.headers.Authorization,'Bearer fixture');
  assert.equal(init.redirect,'error');calls.push([init.method,u.pathname]);
  if(u.pathname==='/v1/projects/proj_'+pin.id+'/branches')return Response.json(page([{id:wrongBranch?'br_other':pin.branchId,gitName:'main',role:'production'}]));
  if(u.pathname==='/v1/apps'){assert.equal(u.searchParams.get('projectId'),'proj_'+pin.id);assert.equal(u.searchParams.get('branchGitName'),'main');return Response.json(page([appRow]));}
  if(u.pathname==='/v1/apps/'+pin.serviceId+'/deployments')return Response.json(page([deployment()]));
  if(u.pathname==='/v1/apps/'+pin.serviceId)return Response.json({data:changeAfterInventory?{...appRow,latestDeploymentId:target}:appRow});
  if(u.pathname==='/v1/deployments/'+target){
   if(firstDetailError&&reads++===0)return new Response(null,{status:503});
   if(postStopReadError&&post&&postReads++===0)return new Response(null,{status:503});
   return Response.json({data:deployment()});
  }
  if(u.pathname==='/v1/deployments/'+target+'/stop'&&init.method==='POST'){post++;return new Response(null,{status:204});}
  assert.fail('unexpected endpoint '+u.pathname);
 };
 return {request,calls,posts:()=>post};
}
const opts={attempts:3,pause:async()=>{}};
test('stop-only recovery survives first detail failure and needs no artifact or schema plan',async()=>{
 const f=fixture({firstDetailError:true});const r=await reconcileVersion(name,id,'fixture',f.request,opts);
 assert.equal(f.posts(),1);assert.equal(r.versionStopped,true);assert.equal(r.schemaState,'UNKNOWN');
 assert.deepEqual(f.calls.filter(x=>x[0]!=='GET'),[['POST','/v1/deployments/'+id+'/stop']]);
});
test('reconciliation refuses other branch, foreign or promoted version; stopped is no-op',async()=>{
 for(const options of [{foreign:true},{live:true},{wrongBranch:true}]){
  const f=fixture(options);await assert.rejects(()=>reconcileVersion(name,id,'fixture',f.request,opts));assert.equal(f.posts(),0);
 }
 const f=fixture({stopped:true});assert.equal((await reconcileVersion(name,id,'fixture',f.request,opts)).versionStopped,true);assert.equal(f.posts(),0);
});

test('a transient GET failure after stop is retried without repeating POST',async()=>{
 const f=fixture({postStopReadError:true});
 const receipt=await reconcileVersion(name,id,'fixture',f.request,opts);
 assert.equal(receipt.versionStopped,true);
 assert.equal(f.posts(),1);
 assert.equal(receipt.schemaState,'UNKNOWN');
});
test('an identity mismatch during stop readback never proves stopped',async()=>{
 const f=fixture({foreignAfterStop:true});
 await assert.rejects(()=>reconcileVersion(name,id,'fixture',f.request,opts),/version_stop_unverified|version_stop_refused/);
 assert.equal(f.posts(),1);
});

test('auth update recovery stops exact failed candidate while the pinned predecessor stays live',async()=>{
 const f=fixture({predecessor:true});
 const receipt=await reconcileVersion(name,id,'fixture',f.request,opts);
 assert.equal(receipt.versionStopped,true);assert.equal(f.posts(),1);
 assert.deepEqual(f.calls.filter(x=>x[0]!=='GET'),[['POST','/v1/deployments/'+id+'/stop']]);
 for(const options of [{predecessor:true,wrongOrigin:true},{predecessor:true,changeAfterInventory:true},
   {predecessor:true,target:previousControl.id}]){
  const refused=fixture(options);
  await assert.rejects(()=>reconcileVersion(name,options.target??id,'fixture',refused.request,opts));
  assert.equal(refused.posts(),0);
 }
});
