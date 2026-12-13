import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {ensureSettings,verifyDestination} from './order-credential-handoff.mjs';
const values=()=>({FBMN_ORDER_CONTROL_WRAP_KEY:randomBytes(32).toString('base64url'),FBMN_FIRST_NPP_RELAY_TOKEN:randomBytes(32).toString('base64url'),FBMN_ORDER_WEB_PUSH_EDGE_KEY:randomBytes(32).toString('hex'),FBMN_ORDER_WEB_PUSH_VAPID_JWK:JSON.stringify(generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'jwk'}))});
test('validate all settings and configure only absent entries',async()=>{
 const v=values(),present=new Set(['FBMN_FIRST_NPP_RELAY_TOKEN','FBMN_TURSO_PLATFORM_TOKEN']),calls=[];
 const ops={names:async()=>present,recheck:async()=>{},store:async(name,value)=>{assert.equal(value,v[name]);calls.push(name);present.add(name);}};
 await ensureSettings(v,ops);assert.deepEqual(calls,['FBMN_ORDER_CONTROL_WRAP_KEY','FBMN_ORDER_WEB_PUSH_EDGE_KEY','FBMN_ORDER_WEB_PUSH_VAPID_JWK']);
 await ensureSettings(v,ops);assert.equal(calls.length,3);
 await assert.rejects(()=>ensureSettings({...v,FBMN_ORDER_WEB_PUSH_VAPID_JWK:''},ops),/source_settings_invalid/);assert.equal(calls.length,3);
});
test('refuse changed protected destination before setting anything',()=>{
 const repo={id:1487165614,full_name:'milktea-cus/FBMN-Order',owner:{id:301684921,type:'User'},default_branch:'main'};
 const env={name:'fbmn-instance-production',id:9,deployment_branch_policy:{custom_branch_policies:true,protected_branches:false}};
 const rules={total_count:1,branch_policies:[{name:'main',type:'branch'}]};
 const policy={schemaVersion:1,environmentId:9,target:{instanceId:'fbmn-order',productionEnabled:false,repository:{id:repo.id,fullName:repo.full_name,ownerId:301684921,releaseActorId:301684921,issue:2},backend:{prismaProjectId:'ljz0slruw02mndemnp92loz2',prismaServiceId:'cps_mzp3zeom4lzm4lze5j4c71y3',tursoUrl:'libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io'},connector:{origin:'https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build'}},inventory:{prisma:{projectId:'ljz0slruw02mndemnp92loz2',serviceId:'cps_mzp3zeom4lzm4lze5j4c71y3'},turso:{url:'libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io'}}};
 verifyDestination(repo,env,rules,policy);
 assert.throws(()=>verifyDestination({...repo,id:99},env,rules,policy),/order_repository/);
 assert.throws(()=>verifyDestination(repo,env,{...rules,branch_policies:[{name:'*'}]},policy),/order_environment/);
 assert.throws(()=>verifyDestination(repo,env,rules,{...policy,environmentId:10}),/order_protected_target/);
});
