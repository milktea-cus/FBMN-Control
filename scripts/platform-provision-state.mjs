import {createHash} from 'node:crypto';
import {readdirSync,readFileSync,lstatSync,readlinkSync,realpathSync} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {roleKeys,configurationDigest} from './platform-runtime-proof.mjs';
const need=(ok,code)=>{if(!ok)throw Error(code);};
const hash=/^[a-f0-9]{64}$/,sha=/^[a-f0-9]{40}$/;
const canonical=id=>typeof id==='string'?id.replace(/^proj_/,''):null;
export function parseReceipts(value){
 need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>Object.hasOwn(roleKeys,k)),'role_receipt_invalid');
 for(const [name,x] of Object.entries(value)){
  need(x&&Object.keys(x).sort().join(',')==='artifactDigest,branchId,configuration,deploymentId,name,projectId,serviceId,sourceSha'&&x.name===name&&sha.test(x.sourceSha??'')&&/^(?:proj_)?[a-z0-9]{16,40}$/.test(x.projectId??'')&&/^br_[a-z0-9]+$/.test(x.branchId??'')&&/^cps_[a-z0-9]+$/.test(x.serviceId??'')&&(x.deploymentId===null||/^cpv_[a-z0-9]+$/.test(x.deploymentId??''))&&hash.test(x.artifactDigest??'')&&x.configuration&&Object.keys(x.configuration).sort().join(',')==='digest,salt'&&hash.test(x.configuration.salt??'')&&hash.test(x.configuration.digest??''),'role_receipt_invalid');
 }
 return value;
}
// Hash the exact tested role code/dependencies; only the non-secret runtime
// proof is generated later. Stable across source commits that do not change it.
export function roleArtifactDigest(directory){
 const root=realpathSync(directory),h=createHash('sha256');
 const walk=(dir,prefix='')=>{
  for(const entry of readdirSync(dir).sort()){
   const name=prefix+entry,path=join(dir,entry),stat=lstatSync(path);
   if(name==='provision-config.json')continue;
   if(stat.isDirectory()){walk(path,name+'/');continue;}
   if(stat.isSymbolicLink()){
    const target=realpathSync(path),rel=relative(root,target);
    need(rel!==''&&!rel.startsWith('../')&&rel!=='..'&&!rel.startsWith('/'),'role_artifact_symlink');
    h.update(JSON.stringify(['link',name,readlinkSync(path)]));continue;
   }
   need(stat.isFile(),'role_artifact_invalid');
   h.update(JSON.stringify(['file',name,stat.size]));h.update(readFileSync(path));
  }
 };
 walk(root);return h.digest('hex');
}
export function verifyReceiptConfiguration(receipt,artifactDigest,values){
 need(receipt.artifactDigest===artifactDigest,'role_artifact_changed_requires_adoption');
 need(configurationDigest(receipt.name,values,receipt.configuration.salt)===receipt.configuration.digest,'role_configuration_mismatch');
}
// No writes are allowed while either role has an unrecognized active version.
// A known unpromoted version is resumed, never silently replaced.
export function roleHistory({name,projectId,branchId,serviceId,liveId=null},versions,receipt){
 need(Array.isArray(versions)&&versions.length<=1000&&new Set(versions.map(x=>x.id)).size===versions.length,'role_version_conflict');
 need(versions.every(v=>/^cpv_[a-z0-9]+$/.test(v.id??'')&&typeof v.status==='string'&&(v.serviceId===undefined||v.serviceId===serviceId)),'role_version_conflict');
 if(receipt)need(receipt.name===name&&canonical(receipt.projectId)===canonical(projectId)&&receipt.branchId===branchId&&receipt.serviceId===serviceId,'role_receipt_identity_mismatch');
 const active=versions.filter(v=>v.status!=='stopped');
 if(liveId!==null){
  need(receipt&&receipt.deploymentId===liveId&&active.length===1&&active[0].id===liveId,'role_already_live_needs_adoption');
  return {kind:'live',id:liveId};
 }
 if(!active.length)return {kind:'empty',id:null};
 need(receipt&&active.length===1&&active[0].id===receipt.deploymentId,'role_version_conflict');
 return {kind:'candidate',id:receipt.deploymentId};
}
export async function resumeCandidate(receipt,ops){
 const detail=await ops.detail(receipt.deploymentId);
 need(detail.id===receipt.deploymentId&&detail.serviceId===receipt.serviceId&&detail.status!=='stopped','role_deployment_identity_mismatch');
 await ops.probe(detail.previewDomain);
 await ops.recheck();
 const before=await ops.app(receipt.serviceId);
 need(before.id===receipt.serviceId&&canonical(before.projectId)===canonical(receipt.projectId),'role_service_identity_mismatch');
 if(before.latestDeploymentId===receipt.deploymentId)return before;
 need(before.latestDeploymentId==null,'role_version_conflict');
 await ops.promote(receipt.serviceId,receipt.deploymentId);
 const after=await ops.app(receipt.serviceId);
 need(after.id===receipt.serviceId&&canonical(after.projectId)===canonical(receipt.projectId)&&after.latestDeploymentId===receipt.deploymentId,'role_live_readback_failed');
 return after;
}
