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
const fields=['latestDeploymentId','appEndpointDomain'];
// CI showed the SDK preserves explicit null. Do not assert that it changes
// null into undefined: separately exercise the documented optional fields.
for(const omitted of [[],[fields[0]],[fields[1]],fields]){
  record={...raw};
  for(const field of omitted)delete record[field];
  const initial=await sdk.showApp({appId:expected.id});
  assert.ok(initial.isOk(),'real SDK must map the service record');
  for(const field of fields){
    assert.equal(initial.value[field],omitted.includes(field)?undefined:null);
  }
  verifyInitialApiService(initial.value,expected);
  const oldGuard=initial.value.latestDeploymentId===null&&initial.value.appEndpointDomain===null;
  assert.equal(oldGuard,omitted.length===0,'strict-null guard rejects omitted optional fields, not explicit nulls');
}
console.log('FBMN pinned SDK service contract: explicit null preserved; omitted optional fields reproduce strict-null rejection; corrected guard accepts both');
for(const field of fields){
  for(const value of ['cpv_live','live.prisma.app','',false,0]){
    record={...raw,[field]:value};
    const live=await sdk.showApp({appId:expected.id});
    assert.ok(live.isOk());
    assert.throws(()=>verifyInitialApiService(live.value,expected),/unexpected_live_version/);
  }
}
assert.equal(reads,14);
console.log('FBMN pinned SDK service contract: present or malformed live ID/domain denied; no provider requests');
