// This command only accepts the merge of incident PR 31, not an arbitrary
// caller-selected branch, older SHA, PR head or deployment.
import {readFileSync,writeFileSync,appendFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {verifyMainCi} from './prisma-service-prepare.mjs';
const repo='milktea-cus/FBMN-Order',control='milktea-cus/FBMN-Control',id=1487165614,pr=31;
const need=(v,code)=>{if(!v)throw Error(code);};
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
export function upgradeContext(env,event,auth){
 need(env.GITHUB_REPOSITORY===control&&env.GITHUB_REPOSITORY_ID==='1489891113'&&env.GITHUB_REPOSITORY_OWNER_ID==='301684921'&&
  env.GITHUB_ACTOR_ID==='301684921'&&env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_EVENT_NAME==='issue_comment'&&
  env.GITHUB_RUN_ATTEMPT==='1'&&sha(env.GITHUB_SHA)&&event?.action==='created'&&event.repository?.id===1489891113&&
  event.issue?.number===1&&event.issue.state==='closed'&&event.issue.pull_request?.url==='https://api.github.com/repos/'+control+'/pulls/1'&&
  event.sender?.id===301684921&&event.comment?.user?.id===301684921&&auth?.instance==='fbmn-control'&&
  auth.operation==='order-handoff'&&auth.sourceSha===env.GITHUB_SHA&&auth.productionAuthorized===false,'upgrade_context');
 const prefix='/upgrade fbmn order '+env.GITHUB_SHA+' ',body=event.comment.body;
 need(typeof body==='string'&&body.startsWith(prefix)&&sha(body.slice(prefix.length)),'upgrade_context');
 const orderSha=body.slice(prefix.length);
 need(orderSha!=='70d8402e09cd99091087e6cb14c18b15d4be6f9f','upgrade_context');
 return orderSha;
}
export function verifyMergedMaintenance(pull,orderSha,runs){
 need(pull?.number===pr&&pull.merged===true&&pull.merge_commit_sha===orderSha&&pull.state==='closed'&&
  pull.base?.ref==='main'&&pull.base.repo?.id===id&&pull.head?.repo?.id===id&&sha(pull.head?.sha)&&
  typeof pull.head.ref==='string','upgrade_merge');
 const matched=runs?.workflow_runs?.filter(r=>r.name==='FBMN CI'&&r.path==='.github/workflows/ci.yml'&&
  r.event==='pull_request'&&r.head_sha===pull.head.sha&&r.head_branch===pull.head.ref&&r.repository?.id===id&&r.head_repository?.id===id)
  .sort((a,b)=>b.id-a.id);
 need(matched?.length&&matched[0].status==='completed'&&matched[0].conclusion==='success','upgrade_pr_ci');
}
export async function verifyUpgrade(env,event,auth,request=fetch){
 const orderSha=upgradeContext(env,event,auth),token=env.FBMN_GITHUB_CONFIG_TOKEN;
 need(typeof token==='string'&&token.length>=20,'upgrade_credential');
 await verifyMainCi(env,'fbmn-control',request);
 const orderEnv={...env,GITHUB_REPOSITORY:repo,GITHUB_REPOSITORY_ID:String(id),GITHUB_SHA:orderSha,GH_TOKEN:token};
 await verifyMainCi(orderEnv,'fbmn-order',request);
 async function get(path){
  const r=await request('https://api.github.com/repos/'+repo+path,{method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'}});
  need(r.ok,'upgrade_github');return r.json();
 }
 const pull=await get('/pulls/'+pr);
 need(sha(pull?.head?.sha),'upgrade_merge');
 const runs=await get('/actions/runs?head_sha='+pull.head.sha+'&event=pull_request&per_page=100');
 verifyMergedMaintenance(pull,orderSha,runs);
 return {orderSha,controlSha:env.GITHUB_SHA,pr};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const e=process.env,event=JSON.parse(readFileSync(e.GITHUB_EVENT_PATH,'utf8'));
  const auth=JSON.parse(readFileSync(join(e.RUNNER_TEMP,'fbmn-first-schema-policy.json'),'utf8'));
  const proof=await verifyUpgrade(e,event,auth);
  writeFileSync(join(e.RUNNER_TEMP,'fbmn-order-upgrade-preflight.json'),JSON.stringify(proof));
  appendFileSync(e.GITHUB_OUTPUT,'sha='+proof.orderSha+'\n');
  console.log('FBMN exact reviewed Order maintenance merge and both main CIs verified');
 }catch{console.error('FBMN Order upgrade preflight refused');process.exitCode=1;}
}
