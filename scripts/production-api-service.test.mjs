import assert from 'node:assert/strict';
import {test} from 'node:test';
import {verifyInitialApiService} from './production-api-service.mjs';
const expected={id:'cps_fixture',projectId:'proj_fixture',name:'fbmn-control',region:'ap-southeast-1'};
const initial={...expected,latestDeploymentId:null,appEndpointDomain:null};
test('initial SDK service accepts only nullish absent optional live fields',()=>{
  for(const latestDeploymentId of [null,undefined]){
    for(const appEndpointDomain of [null,undefined]){
      assert.doesNotThrow(()=>verifyInitialApiService({...initial,latestDeploymentId,appEndpointDomain},expected));
    }
  }
  assert.doesNotThrow(()=>verifyInitialApiService({...expected},expected));
});
test('existing live state and malformed optional values always refuse',()=>{
  for(const field of ['latestDeploymentId','appEndpointDomain']){
    for(const value of ['cpv_live','live.prisma.app','',false,0,{},[]]){
      assert.throws(()=>verifyInitialApiService({...initial,[field]:value},expected),/unexpected_live_version/);
    }
  }
});
test('service identity checks stay exact and return only fixed diagnostics',()=>{
  for(const [field,code] of [['id','service_id_mismatch'],['projectId','service_project_mismatch'],['name','service_name_mismatch'],['region','service_region_mismatch']]){
    for(const value of [undefined,null,'other-target','secret-fixture']){
      assert.throws(()=>verifyInitialApiService({...initial,[field]:value},expected),error=>error.message===code);
    }
  }
  for(const value of [null,undefined,{},false]){
    assert.throws(()=>verifyInitialApiService(value,expected),/service_id_mismatch/);
  }
});
