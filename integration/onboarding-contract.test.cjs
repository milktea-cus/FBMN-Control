'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {spawnSync} = require('node:child_process');
const {resolve,join} = require('node:path');
const {randomBytes} = require('node:crypto');
const {onboardingFiles} = require('../dist/src/registry-operations');
assert.equal(process.env.NODE_ENV,'test');
assert.ok(process.env.FBMN_ORDER_ROOT);
const root=resolve(process.env.FBMN_ORDER_ROOT);
const {readPublicProfile,applyPublicProfile}=require(join(root,'dist/src/public-runtime'));
const {readConfig,readImageOrigin}=require(join(root,'dist/src/config'));
const {readConnectorConfig}=require(join(root,'dist/src/control-connector'));
const {readNeonConfig}=require(join(root,'dist/src/neon-auth'));
const origin='https://control.example.com';
function inventory(id){return {
  repoId:id==='npp-a'?1001:1002,repoOwnerId:100,repoOwnerType:'User',releaseActorId:100,releaseIssue:2,
  repoFullName:'integration/'+id,displayName:'NPP '+id,
  prismaWorkspaceId:'workspace-fixture',prismaProjectId:'project-'+id,prismaServiceId:'service-'+id,
  apiOrigin:'https://api-'+id+'.example.com',pagesOrigin:'https://'+id+'.pages.dev',
  tursoUrl:'libsql://'+id+'.turso.io',databaseProjectId:'group-'+id,databaseId:'db-'+id,
  neonProjectId:'neon-'+id,neonAuthUrl:'https://ep-'+id+'.neonauth.us-east-1.aws.neon.build/neondb/auth',
  cloudflareAccountId:'a'.repeat(32),pagesProject:id,
  imageWorker:'img-'+id,imageBucket:'img-'+id,imageOrigin:'https://img-'+id+'.example.com',
  releaseWorker:'apk-'+id,releaseBucket:'apk-'+id,releaseOrigin:'https://apk-'+id+'.example.com',
  adminApplicationId:'vn.fbmn.'+id.replace('-',''),adminSignerSha256:(id==='npp-a'?'a':'b').repeat(64),
  firebaseAdminProjectId:'firebase-'+id,firebaseAdminAppId:'1:100000:android:abcdef1234567890',
};}
function validateManifest(manifest){
  // Execute Order's actual Python validator, not a reimplementation in this repo.
  const script='import sys,json\nsys.path.insert(0,sys.argv[1])\nfrom manifest import validate_instance\nvalidate_instance(json.load(sys.stdin),complete=True)\n';
  const result=spawnSync('python3',['-c',script,resolve(root,'../infra/instance')],
    {input:JSON.stringify(manifest),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
}
test('Control generates both NPP files accepted by actual Order runtime and complete manifest validator',()=>{
  const profiles=[];
  for(const id of ['npp-a','npp-b']){
    const m=inventory(id),bundle=onboardingFiles(id,m,origin);
    assert.deepEqual(Object.keys(bundle.files).sort(),['backend/instance.public.json','config/instance.json']);
    const manifest=bundle.files['config/instance.json'],profile=bundle.files['backend/instance.public.json'];
    validateManifest(manifest);
    assert.equal(bundle.productionEnabled,false);
    assert.equal(manifest.productionEnabled,false);assert.equal(manifest.connector.enabled,false);
    assert.deepEqual(readPublicProfile(profile),profile);
    assert.throws(()=>applyPublicProfile({NODE_ENV:'production'},profile));
    const runtime=applyPublicProfile({NODE_ENV:'production',FBMN_CONTROL_ORIGIN:origin},profile);
    assert.equal(runtime.DATABASE_URL,m.tursoUrl);
    assert.equal(runtime.FBMN_INSTANCE_ID,id);
    assert.equal(runtime.TURSO_AUTH_TOKEN,undefined);
    assert.equal(runtime.FBMN_PRODUCTION_ENABLED,undefined);
    assert.throws(()=>readConfig(runtime));
    const authorized={...runtime,FBMN_PRODUCTION_ENABLED:'true',TURSO_AUTH_TOKEN:'isolated-fixture',
      FBMN_EXPECTED_TURSO_URL:m.tursoUrl,FBMN_EXPECTED_NEON_AUTH_URL:m.neonAuthUrl,
      FBMN_EXPECTED_AUTH_ORIGIN:m.pagesOrigin,FBMN_EXPECTED_IMAGE_ORIGIN:m.imageOrigin,
      FBMN_BUILD_SHA:'a'.repeat(40),FBMN_CONTROL_WRAP_KEY:randomBytes(32).toString('base64url')};
    assert.equal(readConfig(authorized).url,m.tursoUrl);
    assert.equal(readNeonConfig(authorized).baseUrl,m.neonAuthUrl);
    assert.equal(readImageOrigin(authorized),m.imageOrigin);
    const connector=readConnectorConfig(authorized);
    assert.equal(connector.instanceId,id);assert.deepEqual(connector.inventory,m);
    assert.equal(manifest.repository.id,connector.inventory.repoId);
    assert.equal(manifest.backend.tursoUrl,connector.inventory.tursoUrl);
    assert.throws(()=>applyPublicProfile({FBMN_CONTROL_ORIGIN:'https://wrong.example.com'},profile));
    assert.throws(()=>applyPublicProfile({FBMN_CONTROL_ORIGIN:origin,DATABASE_URL:'libsql://wrong.turso.io'},profile));
    assert.throws(()=>applyPublicProfile({FBMN_CONTROL_ORIGIN:origin,FBMN_INSTANCE_ID:'wrong-npp'},profile));
    profiles.push(profile);
  }
  assert.notEqual(profiles[0].inventory.tursoUrl,profiles[1].inventory.tursoUrl);
  assert.notEqual(profiles[0].inventory.adminApplicationId,profiles[1].inventory.adminApplicationId);
  assert.throws(()=>applyPublicProfile({FBMN_CONTROL_ORIGIN:origin,
    FBMN_CONTROL_INVENTORY_JSON:JSON.stringify(profiles[0].inventory)},profiles[1]));
});
test('no generated file can carry private fields, pairing authority or a substituted credential origin',()=>{
  for(const key of ['token','TURSO_AUTH_TOKEN','privateKey','FBMN_CONTROL_ENROLLMENT_SECRET']){
    assert.throws(()=>onboardingFiles('npp-a',{...inventory('npp-a'),[key]:'private-fixture'},origin));
  }
  const bundle=onboardingFiles('npp-a',inventory('npp-a'),origin);
  const profile=bundle.files['backend/instance.public.json'];
  assert.throws(()=>readPublicProfile({...profile,productionEnabled:true}));
  assert.throws(()=>applyPublicProfile({FBMN_CONTROL_ORIGIN:origin},{...profile,controlOrigin:'https://other.example.com'}));
});
