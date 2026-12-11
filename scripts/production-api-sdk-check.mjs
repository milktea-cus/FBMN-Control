// Run against the installed, pinned SDK before retaining the CI artifact.
// Only the transport is mocked: showApp and its DTO mapping are the real SDK.
import assert from 'node:assert/strict';
import {ComputeClient} from '@prisma/compute-sdk';
import {verifyInitialApiService} from './production-api-service.mjs';
const expected={id:'cps_fixture',projectId:'proj_fixture',name:'fbmn-control',region:'ap-southeast-1'};
const raw={...expected,type:'app',url:null,region:{id:expected.region,name:'Singapore'},branchId:'br_fixture',latestDeploymentId:null,appEndpointDomain:null,createdAt:'2026-12-11T00:00:00.000Z'};
let record=raw,reads=0;
globalThis.fetch=async()=>{throw Error('network_forbidden_in_sdk_contract_check');};
const client={GET:async()=>{reads++;return {data:{data:record},response:Response.json({data:record})};}};
const sdk=new ComputeClient(client);
const initial=await sdk.showApp({appId:expected.id});
assert.ok(initial.isOk(),'real SDK must map a valid API service record');
assert.equal(reads,1);
verifyInitialApiService(initial.value,expected);
// Reproduce the exact old failure, not just a hand-written undefined fixture.
assert.equal(initial.value.latestDeploymentId===null&&initial.value.appEndpointDomain===null,false,'old strict-null predicate must reproduce the reported failure with the pinned SDK');
console.log('FBMN pinned SDK service contract: old strict-null predicate rejected; corrected guard accepted; live ID type='+typeof initial.value.latestDeploymentId+'; live domain type='+typeof initial.value.appEndpointDomain);
for(const changed of [{latestDeploymentId:'cpv_live'},{appEndpointDomain:'live.prisma.app'}]){
  record={...raw,...changed};
  const live=await sdk.showApp({appId:expected.id});
  assert.ok(live.isOk());
  assert.throws(()=>verifyInitialApiService(live.value,expected),/unexpected_live_version/);
}
assert.equal(reads,3);
console.log('FBMN pinned SDK service contract: present live ID/domain still denied; no provider requests');
