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
 const policy={
 "schemaVersion": 1,
 "environmentId": 9,
 "target": {
  "schemaVersion": 1,
  "instanceId": "fbmn-order",
  "displayName": "FBMN Order",
  "productionEnabled": false,
  "repository": {
   "fullName": "milktea-cus/FBMN-Order",
   "id": 1487165614,
   "ownerId": 301684921,
   "issue": 2,
   "ownerType": "User",
   "releaseActorId": 301684921
  },
  "backend": {
   "prismaProjectId": "ljz0slruw02mndemnp92loz2",
   "prismaServiceId": "cps_mzp3zeom4lzm4lze5j4c71y3",
   "apiOrigin": "https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build",
   "tursoUrl": "libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io",
   "neonAuthUrl": "https://ep-tiny-boat-bi1044kr.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth"
  },
  "cloudflare": {
   "accountId": "e29ec156139b3750d875a9c45ed477ec",
   "pagesProject": "fbmn-order",
   "pagesOrigin": "https://fbmn-order.pages.dev",
   "imageWorker": "fbmn-order-images",
   "imageOrigin": "https://fbmn-order-images.milktea-cus.workers.dev",
   "imageBucket": "fbmn-order-images",
   "releaseWorker": "fbmn-order-admin-release",
   "releaseOrigin": "https://fbmn-order-admin-release.milktea-cus.workers.dev",
   "releaseBucket": "fbmn-order-admin-releases"
  },
  "admin": {
   "applicationId": "vn.fbmn.sales",
   "signerSha256": "0f0fd963464a8c92f95d112009e5005e0cd41119d4476327761e088a04d5e177",
   "firebaseProjectId": "fbmn-sales",
   "firebaseAppId": "1:608086822197:android:ac7c19e6dd93bbe0dfd07c"
  },
  "connector": {
   "protocolVersion": 1,
   "enabled": false,
   "origin": "https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build"
  }
 },
 "inventory": {
  "prisma": {
   "projectId": "ljz0slruw02mndemnp92loz2",
   "serviceId": "cps_mzp3zeom4lzm4lze5j4c71y3",
   "origin": "https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build"
  },
  "turso": {
   "url": "libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io"
  },
  "neon": {
   "authUrl": "https://ep-tiny-boat-bi1044kr.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth"
  },
  "pages": {
   "accountId": "e29ec156139b3750d875a9c45ed477ec",
   "project": "fbmn-order",
   "origin": "https://fbmn-order.pages.dev"
  },
  "images": {
   "accountId": "e29ec156139b3750d875a9c45ed477ec",
   "worker": "fbmn-order-images",
   "bucket": "fbmn-order-images",
   "origin": "https://fbmn-order-images.milktea-cus.workers.dev",
   "publicBucket": false
  },
  "adminRelease": {
   "accountId": "e29ec156139b3750d875a9c45ed477ec",
   "worker": "fbmn-order-admin-release",
   "bucket": "fbmn-order-admin-releases",
   "origin": "https://fbmn-order-admin-release.milktea-cus.workers.dev",
   "publicBucket": false,
   "applicationId": "vn.fbmn.sales",
   "signerSha256": "0f0fd963464a8c92f95d112009e5005e0cd41119d4476327761e088a04d5e177"
  },
  "adminFirebase": {
   "projectId": "fbmn-sales",
   "appId": "1:608086822197:android:ac7c19e6dd93bbe0dfd07c",
   "applicationId": "vn.fbmn.sales"
  }
 }
};
 verifyDestination(repo,env,rules,policy);
 assert.throws(()=>verifyDestination({...repo,id:99},env,rules,policy),/order_repository/);
 assert.throws(()=>verifyDestination(repo,env,{...rules,branch_policies:[{name:'*'}]},policy),/order_environment/);
 assert.throws(()=>verifyDestination(repo,env,rules,{...policy,environmentId:10}),/order_protected_target/);
 const old=structuredClone(policy);
 for(const [group,keys] of Object.entries({backend:['apiOrigin'],cloudflare:['imageWorker','imageOrigin','releaseWorker','releaseOrigin'],admin:['signerSha256'],connector:['origin']}))for(const key of keys)old.target[group][key]=null;
 Object.assign(old.inventory.prisma,{origin:null});
 Object.assign(old.inventory.images,{origin:null,worker:null});
 Object.assign(old.inventory.adminRelease,{origin:null,worker:null,signerSha256:null});
 verifyDestination(repo,env,rules,old);
 for(const original of [old,policy]){
  const unlocked=structuredClone(original);unlocked.target.connector.enabled=true;
  assert.throws(()=>verifyDestination(repo,env,rules,unlocked),/order_protected_target/);
 }
 const mixed=structuredClone(old);mixed.target.connector.origin=policy.target.connector.origin;
 assert.throws(()=>verifyDestination(repo,env,rules,mixed),/order_protected_target/);
 const wrong=structuredClone(policy);wrong.inventory.adminRelease.bucket='other';
 assert.throws(()=>verifyDestination(repo,env,rules,wrong),/order_protected_target/);
});

test('handoff stops when authorization changes before the first configuration operation',async()=>{
 const v=values();let checks=0,writes=0;
 await assert.rejects(()=>ensureSettings(v,{names:async()=>new Set(),recheck:async()=>{if(++checks===2)throw Error('main_advanced');},store:async()=>{writes++;}}),/main_advanced/);
 assert.equal(writes,0);
});
test('handoff preserves an entry observed on final inventory and stops on changed authorization after a write',async()=>{
 const v=values(),present=new Set(Object.keys(v).slice(1));let reads=0,writes=0;
 await ensureSettings(v,{names:async()=>{if(++reads===2)present.add('FBMN_ORDER_CONTROL_WRAP_KEY');return present;},recheck:async()=>{},store:async()=>{writes++;}});
 assert.equal(writes,0);
 let checks=0;
 await assert.rejects(()=>ensureSettings(v,{names:async()=>new Set(),recheck:async()=>{if(++checks===3)throw Error('main_advanced');},store:async()=>{writes++;}}),/main_advanced/);
 assert.equal(writes,1);
});
