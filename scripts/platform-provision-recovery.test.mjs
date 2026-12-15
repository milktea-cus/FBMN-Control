import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {configurationDigest,verifyRuntimeProof,roleKeys} from './platform-runtime-proof.mjs';
import {parseReceipts,roleArtifactDigest,verifyReceiptConfiguration,roleHistory,resumeCandidate} from './platform-provision-state.mjs';
const sha='a'.repeat(40),salt='b'.repeat(64),artifact='c'.repeat(64);
const values=Object.fromEntries(roleKeys['fbmn-relay'].map(k=>[k,'fixture-'+k]));
const proof={schema:1,role:'fbmn-relay',sourceSha:sha,salt,digest:configurationDigest('fbmn-relay',values,salt)};
const receipt={name:'fbmn-relay',sourceSha:sha,projectId:'proj_aaaaaaaaaaaaaaaaaaaa',branchId:'br_aaaa',serviceId:'cps_aaaa',deploymentId:'cpv_aaaa',artifactDigest:artifact,configuration:{salt,digest:proof.digest}};
const target={name:receipt.name,projectId:receipt.projectId,branchId:receipt.branchId,serviceId:receipt.serviceId};
test('every injected value is verified, including the actual Relay DB URL and credentials',()=>{
 assert.equal(verifyRuntimeProof(proof,values),true);
 for(const k of roleKeys['fbmn-relay']){
  assert.throws(()=>verifyRuntimeProof(proof,{...values,[k]:'different'}),/role_configuration_mismatch/);
  const missing={...values};delete missing[k];assert.throws(()=>verifyRuntimeProof(proof,missing),/role_configuration_mismatch/);
 }
 const lookup={FBMN_RESOLVER_LOOKUP_KEY:'retained-key'};
 const p={...proof,role:'fbmn-resolver',digest:configurationDigest('fbmn-resolver',lookup,salt)};
 assert.throws(()=>verifyRuntimeProof(p,{FBMN_RESOLVER_LOOKUP_KEY:'stale-key'}),/role_configuration_mismatch/);
});
test('wrong configuration is refused before the packaged runtime is even imported',()=>{
 const dir=mkdtempSync(join(tmpdir(),'fbmn-guard-'));
 try{
  writeFileSync(join(dir,'provision.mjs'),readFileSync(new URL('./platform-runtime-proof.mjs',import.meta.url)));
  writeFileSync(join(dir,'resolver-directory-proof.mjs'),readFileSync(new URL('./resolver-directory-proof.mjs',import.meta.url)));
  writeFileSync(join(dir,'provision-config.json'),JSON.stringify(proof));
  writeFileSync(join(dir,'index.mjs'),"import{writeFileSync}from'node:fs';writeFileSync(new URL('./runtime-started',import.meta.url),'yes');");
  const run=env=>spawnSync(process.execPath,[join(dir,'provision.mjs')],{env,encoding:'utf8',timeout:5000});
  assert.notEqual(run({...values,FBMN_RELAY_DB_URL:'wrong-database'}).status,0);
  assert.equal(existsSync(join(dir,'runtime-started')),false);
  assert.equal(run(values).status,0);
  assert.equal(existsSync(join(dir,'runtime-started')),true);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('all role histories are checked: unknown unpromoted Relay prevents the mutation stage',async()=>{
 const trace=[];
 const inventory=[{...target,name:'fbmn-resolver',serviceId:'cps_other'},{...target}];
 const histories=[[],[{id:'cpv_unknown',status:'running',serviceId:target.serviceId}]];
 async function preflightThenWrite(){
  for(let i=0;i<inventory.length;i++){trace.push('read:'+inventory[i].name);roleHistory(inventory[i],histories[i],undefined);}
  trace.push('write');
 }
 await assert.rejects(preflightThenWrite,/role_version_conflict/);
 assert.deepEqual(trace,['read:fbmn-resolver','read:fbmn-relay']);
});
test('recorded candidate, live version and stopped prior version have distinct resume behavior',()=>{
 const candidate={id:receipt.deploymentId,serviceId:receipt.serviceId,status:'running'};
 assert.deepEqual(roleHistory(target,[candidate],receipt),{kind:'candidate',id:receipt.deploymentId});
 assert.deepEqual(roleHistory({...target,liveId:receipt.deploymentId},[candidate],receipt),{kind:'live',id:receipt.deploymentId});
 assert.deepEqual(roleHistory(target,[{...candidate,status:'stopped'}],receipt),{kind:'empty',id:null});
 assert.throws(()=>roleHistory(target,[candidate,{...candidate,id:'cpv_unknown'}],receipt),/role_version_conflict/);
 assert.throws(()=>roleHistory({...target,serviceId:'cps_other'},[candidate],receipt));
 assert.throws(()=>roleHistory(target,[candidate],{...receipt,deploymentId:null}),/role_version_conflict/);
});
test('same-source unpromoted receipt is probed and promoted, with no new deployment',async()=>{
 const trace=[];let live=null;
 const app=()=>({id:receipt.serviceId,projectId:receipt.projectId,latestDeploymentId:live});
 const result=await resumeCandidate(receipt,{
  detail:async id=>{trace.push('detail:'+id);return{id,serviceId:receipt.serviceId,status:'running',previewDomain:'candidate.prisma.build'};},
  probe:async domain=>{trace.push('probe:'+domain);},recheck:async()=>{trace.push('recheck');},
  app:async()=>app(),promote:async(s,id)=>{trace.push('promote:'+id);live=id;}
 });
 assert.equal(result.latestDeploymentId,receipt.deploymentId);
 assert.deepEqual(trace,['detail:cpv_aaaa','probe:candidate.prisma.build','recheck','promote:cpv_aaaa']);
});
test('a mismatched candidate is never promoted',async()=>{
 const trace=[];
 await assert.rejects(()=>resumeCandidate(receipt,{
  detail:async()=>({id:receipt.deploymentId,serviceId:'cps_wrong',status:'running'}),
  probe:async()=>trace.push('probe'),promote:async()=>trace.push('promote')
 }),/role_deployment_identity_mismatch/);
 assert.deepEqual(trace,[]);
});
test('a protected older receipt is kept only for identical artifact/configuration; new main does not rewrite it',()=>{
 const old=parseReceipts({'fbmn-relay':receipt})['fbmn-relay'];
 assert.doesNotThrow(()=>verifyReceiptConfiguration(old,artifact,values));
 assert.equal(old.sourceSha,sha);
 assert.throws(()=>verifyReceiptConfiguration(old,'d'.repeat(64),values),/role_artifact_changed_requires_adoption/);
 assert.throws(()=>verifyReceiptConfiguration(old,artifact,{...values,FBMN_RELAY_DB_URL:'other'}),/role_configuration_mismatch/);
 assert.doesNotThrow(()=>parseReceipts({'fbmn-relay':{...receipt,deploymentId:null}}));
 assert.throws(()=>parseReceipts({'fbmn-relay':{...receipt,sourceSha:'untrusted'}}),/role_receipt_invalid/);
});
test('artifact identity excludes generated proof, but includes code changes',()=>{
 const dir=mkdtempSync(join(tmpdir(),'fbmn-artifact-'));
 try{
  writeFileSync(join(dir,'index.mjs'),'// runtime');const a=roleArtifactDigest(dir);
  writeFileSync(join(dir,'provision-config.json'),JSON.stringify(proof));assert.equal(roleArtifactDigest(dir),a);
  writeFileSync(join(dir,'index.mjs'),'// changed runtime');assert.notEqual(roleArtifactDigest(dir),a);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('existing Order/Control are never mutable targets of the role provisioner',()=>{
 const src=readFileSync(new URL('./platform-provision.mjs',import.meta.url),'utf8');
 assert.ok(!src.includes('async function addToExisting'));
 assert.ok(src.includes('result.existingProjectsModified=false;result.handoffVerified=false;'));
 assert.ok(src.indexOf('const inspected={};')<src.indexOf('async function retain('));
 assert.ok(src.includes("entrypoint:'provision.mjs'"));
});
