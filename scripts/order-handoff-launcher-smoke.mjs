// Run the deployed index.js launcher with Bun against isolated stub entrypoints.
// Prove correct mode dispatch and refusal before imports, with no remote DB.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {makeHandoffProof,launcher} from './order-handoff-boot.mjs';
const root=mkdtempSync(join(tmpdir(),'order-handoff-launcher-'));
try{
 const sourceSha='a'.repeat(40);
 const keys=['FBMN_PRODUCTION_ENABLED','FBMN_EXPECTED_TURSO_URL','FBMN_EXPECTED_NEON_AUTH_URL','FBMN_EXPECTED_AUTH_ORIGIN','FBMN_EXPECTED_IMAGE_ORIGIN',
  'FBMN_CONTROL_ORIGIN','FBMN_CUSTOMER_RELAY_ORIGIN','FBMN_CUSTOMER_RELAY_TOKEN','FBMN_CONTROL_WRAP_KEY','FBMN_WEB_PUSH_EDGE_KEY','FBMN_WEB_PUSH_VAPID_JWK'];
 const env={PATH:process.env.PATH,HOME:root,...Object.fromEntries(keys.map(k=>[k,'isolated-fixture-'+k]))};
 copyFileSync(new URL('./order-handoff-boot.mjs',import.meta.url),join(root,'order-handoff-boot.mjs'));
 writeFileSync(join(root,'index.js'),launcher);
 writeFileSync(join(root,'plan.json'),JSON.stringify({instance:'fbmn-order',sourceSha}));
 mkdirSync(join(root,'dist'));
 const profile={schemaVersion:1,instanceId:'fbmn-order',controlOrigin:env.FBMN_CONTROL_ORIGIN,
  inventory:{neonAuthUrl:env.FBMN_EXPECTED_NEON_AUTH_URL,tursoUrl:env.FBMN_EXPECTED_TURSO_URL,
   pagesOrigin:env.FBMN_EXPECTED_AUTH_ORIGIN,imageOrigin:env.FBMN_EXPECTED_IMAGE_ORIGIN}};
 const profilePath=join(root,'dist','instance.public.json');
 writeFileSync(profilePath,JSON.stringify(profile));
 for(const mode of ['recovery','business'])writeFileSync(join(root,'order-'+mode+'.mjs'),'console.log('+JSON.stringify('fixture '+mode)+');\n');
 const run=env=>spawnSync('bun',[join(root,'index.js')],{cwd:root,env,encoding:'utf8',timeout:10000});
 for(const mode of ['recovery','business']){
  writeFileSync(join(root,'order-handoff-proof.json'),JSON.stringify(makeHandoffProof(mode,sourceSha,env)));
  const ok=run(env);
  assert.equal(ok.status,0);
  assert.deepEqual(ok.stdout.trim().split(/\r?\n/),['FBMN_ORDER_BOOT_STARTED','FBMN_ORDER_CONFIGURATION_VERIFIED','fixture '+mode]);
  const bad=run({...env,FBMN_CONTROL_WRAP_KEY:'wrong'});
  assert.equal(bad.status,1);
  assert.equal(bad.stdout.trim(),'FBMN_ORDER_BOOT_STARTED');
  assert.equal(bad.stderr.trim(),'FBMN_ORDER_CONFIGURATION_REFUSED');
  // A valid proof must not permit a divergent public profile or missing file.
  writeFileSync(profilePath,JSON.stringify({...profile,controlOrigin:'https://wrong.invalid'}));
  const drift=run(env);
  assert.equal(drift.status,1);
  assert.equal(drift.stdout.trim(),'FBMN_ORDER_BOOT_STARTED');
  assert.equal(drift.stderr.trim(),'FBMN_ORDER_CONFIGURATION_REFUSED');
  rmSync(profilePath);
  const missing=run(env);
  assert.equal(missing.status,1);
  assert.equal(missing.stdout.trim(),'FBMN_ORDER_BOOT_STARTED');
  assert.equal(missing.stderr.trim(),'FBMN_ORDER_CONFIGURATION_REFUSED');
  writeFileSync(profilePath,JSON.stringify(profile));
 }
 console.log('FBMN Order deployed launcher under Bun: explicit mode dispatch and config refusal PASS');
}finally{rmSync(root,{recursive:true,force:true});}
