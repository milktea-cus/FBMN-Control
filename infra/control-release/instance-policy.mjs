// The dedicated Control release plane has no NPP, Customer or legacy fallback.
const expected={
  "schemaVersion": 1,
  "instanceId": "fbmn-control",
  "repository": {
    "fullName": "milktea-cus/FBMN-Control",
    "id": 1489891113,
    "ownerId": 301684921,
    "ownerType": "User",
    "releaseActorId": 301684921
  },
  "environment": "fbmn-instance-production",
  "applicationId": "vn.fbmn.control",
  "accountId": "e29ec156139b3750d875a9c45ed477ec",
  "bucket": "fbmn-control-releases",
  "backupBucket": "fbmn-control-signing-backup",
  "worker": "fbmn-control-release",
  "origin": "https://fbmn-control-release.milktea-cus.workers.dev"
};
const HASH=/^[a-f0-9]{64}$/;
const SHA=/^[a-f0-9]{40}$/;
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export const INSTANCE_MARKER='_private/fbmn-instance.json';
export function validPolicy(p){
 if(!exact(p,[...Object.keys(expected),'sourceSha','signerSha256','mode'])||
   !SHA.test(p.sourceSha??'')||!['disabled','bootstrap','publish'].includes(p.mode)||
   (p.mode==='bootstrap'?p.signerSha256!==null:p.mode==='publish'?!HASH.test(p.signerSha256??''):p.signerSha256!==null&&!HASH.test(p.signerSha256??'')))return false;
 if(!exact(p.repository,Object.keys(expected.repository)))return false;
 return Object.entries(expected).every(([k,v])=>k==='repository'
   ?Object.entries(v).every(([key,value])=>p.repository[key]===value):p[k]===v);
}
export function audience(p,event){
 return validPolicy(p)&&event==='issue_comment'&&p.mode!=='disabled'
   ?'fbmn-control-apk-v1:1489891113:'+p.mode:null;
}
export function marker(p,role){
 if(!validPolicy(p)||!['release','backup'].includes(role))throw Error('invalid policy');
 return {schemaVersion:1,instanceId:p.instanceId,repositoryId:p.repository.id,ownerId:p.repository.ownerId,
   accountId:p.accountId,bucket:role==='release'?p.bucket:p.backupBucket,worker:p.worker,
   origin:p.origin,applicationId:p.applicationId,role};
}
export async function verifyBinding(bucket,p,role='release'){
 if(!bucket||!validPolicy(p))return false;
 const obj=await bucket.get(INSTANCE_MARKER);
 if(!obj||!Number.isSafeInteger(obj.size)||obj.size<1||obj.size>4096)return false;
 try{
  const found=await obj.json(),wanted=marker(p,role);
  return exact(found,Object.keys(wanted))&&Object.keys(wanted).every(k=>found[k]===wanted[k]);
 }catch{return false;}
}
