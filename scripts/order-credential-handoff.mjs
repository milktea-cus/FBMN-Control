// One-time migration of the retained Order runtime settings to its existing
// protected environment. No Control-wide token, DB mutation, or provider deploy.
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createPrivateKey} from 'node:crypto';
import {verifyMainCi} from './prisma-service-prepare.mjs';
import {reviewedMerge} from './invitation-rollout-preflight.mjs';

const control='milktea-cus/FBMN-Control',order='milktea-cus/FBMN-Order';
const environment='fbmn-instance-production',owner=301684921,orderSha='acc4311a2340ca87a95b82cfd1a80444c202436e';
const pins=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
const need=(ok,code)=>{if(!ok)throw Error(code);};
const key=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,'base64url').toString('base64url')===v;
const edge=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function vapid(v){try{const k=JSON.parse(v);return k.kty==='EC'&&k.crv==='P-256'&&typeof k.d==='string'&&createPrivateKey({key:k,format:'jwk'}).asymmetricKeyDetails.namedCurve==='prime256v1';}catch{return false;}}
const fields=Object.freeze({
 FBMN_ORDER_CONTROL_WRAP_KEY:key,FBMN_FIRST_NPP_RELAY_TOKEN:key,FBMN_ORDER_WEB_PUSH_EDGE_KEY:edge,FBMN_ORDER_WEB_PUSH_VAPID_JWK:vapid
});
export function verifyDestination(repo,env,rules,policy){
 const target=policy?.target,inventory=policy?.inventory;
 need(repo?.id===1487165614&&repo.full_name===order&&repo.owner?.id===owner&&repo.owner?.type==='User'&&repo.default_branch==='main','order_repository');
 need(env?.name===environment&&Number.isSafeInteger(env.id)&&env.id>0&&env.deployment_branch_policy?.custom_branch_policies===true&&env.deployment_branch_policy?.protected_branches===false&&
  rules?.total_count===1&&rules.branch_policies?.length===1&&rules.branch_policies[0].name==='main'&&(rules.branch_policies[0].type??'branch')==='branch','order_environment');
 need(policy?.schemaVersion===1&&policy.environmentId===env.id&&target?.instanceId==='fbmn-order'&&target.productionEnabled===false&&
  target.repository?.id===repo.id&&target.repository.fullName===order&&target.repository.ownerId===owner&&target.repository.releaseActorId===owner&&
  target.repository.issue===2&&target.backend?.prismaProjectId===pins.projectId.replace(/^proj_/,'')&&target.backend.prismaServiceId===pins.serviceId&&
  target.backend.tursoUrl===pins.database&&target.connector?.origin===pins.control&&inventory?.prisma?.serviceId===pins.serviceId&&
  inventory.prisma.projectId===pins.projectId.replace(/^proj_/,'')&&inventory.turso?.url===pins.database,'order_protected_target');
}
export async function ensureSettings(values,{names,store,recheck,emit=()=>{}}){
 // Validate the complete source set before writing anything. Destination
 // entries already present are deliberately not replaced by this migration.
 need(Object.entries(fields).every(([name,check])=>check(values[name]))&&
  values.FBMN_ORDER_CONTROL_WRAP_KEY!==values.FBMN_FIRST_NPP_RELAY_TOKEN,'source_settings_invalid');
 for(const name of Object.keys(fields)){
  await recheck();
  if((await names()).has(name)){emit({name,status:'already-present'});continue;}
  // Revalidate the protected destination and both main revisions after
  // reading the inventory; re-read immediately before the configuration
  // operation. GitHub's create-or-update API has no atomic create-only
  // precondition. Do not edit these settings or merge either main during
  // this one-time owner-authorized handoff.
  await recheck();
  if((await names()).has(name)){emit({name,status:'already-present'});continue;}
  await store(name,values[name]);
  await recheck();
  need((await names()).has(name),'destination_readback_failed');
  emit({name,status:'configured'});
 }
}
async function main(env){
 const proof=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-policy.json'),'utf8'));
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
 need(env.GITHUB_REPOSITORY===control&&env.GITHUB_REPOSITORY_ID==='1489891113'&&env.GITHUB_ACTOR_ID===String(owner)&&env.GITHUB_REPOSITORY_OWNER_ID===String(owner)&&env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_RUN_ATTEMPT==='1'&&
  env.GITHUB_EVENT_NAME==='issue_comment'&&event.comment?.body==='/handoff fbmn order credentials '+env.GITHUB_SHA&&proof.operation==='order-credential-handoff'&&proof.instance==='fbmn-control'&&proof.sourceSha===env.GITHUB_SHA&&proof.productionAuthorized===false,'owner_proof');
 const token=env.FBMN_GITHUB_CONFIG_TOKEN;
 need(typeof token==='string'&&token.length>=20,'configuration_permission_missing');
 const temp=mkdtempSync(join(tmpdir(),'fbmn-order-config-'));
 try{
  const child={PATH:env.PATH,HOME:temp,GH_TOKEN:token,GH_HOST:'github.com',CI:'true',NO_COLOR:'1'};
  async function get(repo,path,credential=token){
   const res=await fetch('https://api.github.com/repos/'+repo+path,{headers:{Authorization:'Bearer '+credential,Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(20000)});
   need(res.ok,'github_read_'+res.status);return res.json();
  }
  const path='/environments/'+environment;
  const verifyTarget=async()=>{
   const [repo,protectedEnv,rules,variable,permission]=await Promise.all([get(order,''),get(order,path),get(order,path+'/deployment-branch-policies?per_page=100'),get(order,path+'/variables/FBMN_RELEASE_POLICY'),get(order,'/collaborators/'+encodeURIComponent(env.GITHUB_ACTOR)+'/permission')]);
   need(variable.name==='FBMN_RELEASE_POLICY'&&permission.permission==='admin'&&permission.user?.id===owner,'order_permission');
   verifyDestination(repo,protectedEnv,rules,JSON.parse(variable.value));
  };
  await verifyMainCi(env,'fbmn-control');
  await verifyMainCi({...env,GITHUB_REPOSITORY:order,GITHUB_SHA:orderSha,GH_TOKEN:token},'fbmn-order');
  const orderPr=await get(order,'/pulls/50');
  reviewedMerge(orderPr,orderSha,1487165614,await get(order,'/actions/runs?head_sha='+orderPr.head.sha+'&event=pull_request&per_page=100'),[['FBMN CI','.github/workflows/ci.yml']]);
  const prs=await get(control,'/commits/'+env.GITHUB_SHA+'/pulls?per_page=100',env.GH_TOKEN);
  const matches=prs.filter(p=>p.merge_commit_sha===env.GITHUB_SHA&&p.merged_at&&p.base?.ref==='main');
  need(matches.length===1&&Number.isSafeInteger(matches[0].number),'control_reviewed_merge');
  const cp=await get(control,'/pulls/'+matches[0].number,env.GH_TOKEN);
  reviewedMerge(cp,env.GITHUB_SHA,1489891113,await get(control,'/actions/runs?head_sha='+cp.head.sha+'&event=pull_request&per_page=100',env.GH_TOKEN),[['FBMN Control CI','.github/workflows/ci.yml'],['Order-Control integration','.github/workflows/order-integration.yml']]);
  const recheck=async()=>{
   need((await get(control,'/git/ref/heads/main',env.GH_TOKEN)).object?.sha===env.GITHUB_SHA&&(await get(order,'/git/ref/heads/main')).object?.sha===orderSha,'main_advanced');
   await verifyTarget();
  };
  const names=async()=>{
   const r=await get(order,path+'/secrets?per_page=100');
   need(Array.isArray(r.secrets)&&r.total_count===r.secrets.length,'destination_inventory');
   return new Set(r.secrets.map(v=>v.name));
  };
  await ensureSettings(env,{names,recheck,store:async(name,value)=>{
   need(Object.hasOwn(fields,name),'setting_not_allowed');
   const result=spawnSync('gh',['secret','set',name,'--repo',order,'--env',environment],{cwd:temp,env:child,input:value,encoding:'utf8',timeout:30000,maxBuffer:65536});
   need(result.status===0,'destination_configuration_failed');
  },emit:result=>console.log('Order configuration '+JSON.stringify(result))});
  console.log('FBMN Order credential handoff verified; no runtime deployment or DB change');
 }finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
 main(process.env).catch(error=>{const code=error?.message;console.error('FBMN handoff refused: '+(/^[a-z_]+(?:_[0-9]{3})?$/.test(code??'')?code:'policy_or_provider_refused'));process.exitCode=1;});
