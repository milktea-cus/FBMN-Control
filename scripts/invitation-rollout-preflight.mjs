// Exact reviewed compatible production updates on the established services.
import {readFileSync,writeFileSync,appendFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {verifyMainCi} from './prisma-service-prepare.mjs';
export const orderSha='9bc31257e4398b8cdc071c176c09fce94b43035f';
export const controlFeatureSha='c5cf3a1b06c38fd9c1d6bcbbfef244ff09f32f93';
const control='milktea-cus/FBMN-Control',order='milktea-cus/FBMN-Order',owner=301684921;
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const need=(v,code)=>{if(!v)throw Error(code);};
export function rolloutContext(env,event,auth){
 const controlOnly=event?.comment?.body==='/rollout fbmn control '+env.GITHUB_SHA;
 const prefix='/rollout fbmn order '+env.GITHUB_SHA+' ';
 const body=event?.comment?.body;
 const requested=typeof body==='string'&&body.startsWith(prefix)?body.slice(prefix.length):null;
 const orderOnly=sha(requested);
 need(env.GITHUB_REPOSITORY===control&&env.GITHUB_REPOSITORY_ID==='1489891113'&&
  env.GITHUB_REPOSITORY_OWNER_ID===String(owner)&&env.GITHUB_ACTOR_ID===String(owner)&&
  env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_EVENT_NAME==='issue_comment'&&
  env.GITHUB_RUN_ATTEMPT==='1'&&sha(env.GITHUB_SHA)&&event?.action==='created'&&
  event.repository?.id===1489891113&&event.repository?.owner?.id===owner&&
  event.sender?.id===owner&&event.comment?.user?.id===owner&&
  event.issue?.number===1&&event.issue.state==='closed'&&
  event.issue.pull_request?.url==='https://api.github.com/repos/'+control+'/pulls/1'&&
  event.comment.body===(orderOnly?prefix+requested:(controlOnly?'/rollout fbmn control ':'/rollout fbmn invitation ')+env.GITHUB_SHA)&&
  auth?.instance==='fbmn-control'&&auth.operation===(orderOnly?'order-rollout':controlOnly?'control-rollout':'invitation-rollout')&&
  auth.sourceSha===env.GITHUB_SHA&&auth.serviceId==='cps_rzkrr02qigc09kqiezhjf5lz'&&
  auth.productionAuthorized===false,'rollout_context');
 return orderOnly?{orderSha:requested,controlSha:env.GITHUB_SHA,orderOnly:true}:controlOnly?{controlSha:env.GITHUB_SHA,controlOnly:true}:{orderSha,controlSha:env.GITHUB_SHA,pr:42};
}
export function reviewedMerge(pull,source,id,runs,workflows){
 need(pull?.merged===true&&pull.state==='closed'&&pull.merge_commit_sha===source&&
  pull.base?.ref==='main'&&pull.base.repo?.id===id&&pull.head?.repo?.id===id&&
  sha(pull.head.sha)&&typeof pull.head.ref==='string','rollout_merge');
 for(const [name,path] of workflows){
  const matches=runs?.workflow_runs?.filter(r=>r.name===name&&r.path===path&&
   r.event==='pull_request'&&r.head_sha===pull.head.sha&&r.head_branch===pull.head.ref&&
   r.repository?.id===id&&r.head_repository?.id===id).sort((a,b)=>b.id-a.id);
  need(matches?.length&&matches[0].status==='completed'&&matches[0].conclusion==='success','rollout_pr_ci');
 }
}
export async function verifyRollout(env,event,auth,request=fetch){
 const proof=rolloutContext(env,event,auth),gt=env.FBMN_GITHUB_CONFIG_TOKEN;
 need(typeof gt==='string'&&gt.length>=20,'rollout_credential');
 const orderEnv={...env,GITHUB_REPOSITORY:order,GITHUB_REPOSITORY_ID:'1487165614',GITHUB_SHA:proof.orderSha??orderSha,GH_TOKEN:gt};
 await verifyMainCi(env,'fbmn-control',request);
 if(!proof.controlOnly)await verifyMainCi(orderEnv,'fbmn-order',request);
 async function get(repo,path,token){
  const response=await request('https://api.github.com/repos/'+repo+path,{method:'GET',redirect:'error',
   signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'}});
  need(response.ok,'rollout_github');return response.json();
 }
 if(!proof.controlOnly){
  let pr=42;
  if(proof.orderOnly){
   const prs=await get(order,'/commits/'+proof.orderSha+'/pulls?per_page=100',gt);
   need(Array.isArray(prs),'rollout_merge');
   const matches=prs.filter(p=>p.merge_commit_sha===proof.orderSha&&p.merged_at&&p.base?.ref==='main');
   need(matches.length===1&&Number.isSafeInteger(matches[0].number),'rollout_merge');
   pr=matches[0].number;
  }
  const op=await get(order,'/pulls/'+pr,gt);
  need(op.number===pr&&sha(op.head?.sha),'rollout_merge');
  reviewedMerge(op,proof.orderSha,1487165614,await get(order,'/actions/runs?head_sha='+op.head.sha+'&event=pull_request&per_page=100',gt),
   [['FBMN CI','.github/workflows/ci.yml']]);
 }
 const commits=await get(control,'/commits/'+env.GITHUB_SHA+'/pulls?per_page=100',env.GH_TOKEN);
 need(Array.isArray(commits),'rollout_merge');
 const merged=commits.filter(p=>p.merge_commit_sha===env.GITHUB_SHA&&p.merged_at&&p.base?.ref==='main');
 need(merged.length===1&&Number.isSafeInteger(merged[0].number),'rollout_merge');
 const cp=await get(control,'/pulls/'+merged[0].number,env.GH_TOKEN);
 need(sha(cp.head?.sha),'rollout_merge');
 reviewedMerge(cp,env.GITHUB_SHA,1489891113,await get(control,'/actions/runs?head_sha='+cp.head.sha+'&event=pull_request&per_page=100',env.GH_TOKEN),
  [['FBMN Control CI','.github/workflows/ci.yml'],['Order-Control integration','.github/workflows/order-integration.yml']]);
 const ancestry=await get(control,'/compare/'+controlFeatureSha+'...'+env.GITHUB_SHA,env.GH_TOKEN);
 need(['ahead','identical'].includes(ancestry.status)&&ancestry.merge_base_commit?.sha===controlFeatureSha,'rollout_feature_missing');
 return proof;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const env=process.env,event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
  const auth=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-policy.json'),'utf8'));
  const proof=await verifyRollout(env,event,auth);
  need(proof.controlOnly===true&&!proof.orderOnly,'control_only_rollout');
  writeFileSync(join(env.RUNNER_TEMP,'fbmn-order-upgrade-preflight.json'),JSON.stringify(proof));
  if(proof.orderSha&&env.GITHUB_OUTPUT)appendFileSync(env.GITHUB_OUTPUT,'order_sha='+proof.orderSha+'\n');
  console.log(proof.orderOnly?'FBMN compatible exact reviewed Order main verified':proof.controlOnly?'FBMN compatible exact reviewed Control main verified':'FBMN invitation exact reviewed Control and Order main verified');
 }catch{console.error('FBMN invitation rollout preflight refused');process.exitCode=1;}
}
