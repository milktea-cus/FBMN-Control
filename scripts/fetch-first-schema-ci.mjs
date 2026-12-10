#!/usr/bin/env node
// Consume exactly the archive tested and uploaded by the successful main CI.
// No npm installs, package lifecycle scripts, or mutable cache in this job.
import {createHash} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdirSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {Readable} from 'node:stream';
import {context} from './prisma-inventory.mjs';
import {verifyMainCi} from './prisma-service-prepare.mjs';
import {validatePlan} from './first-schema-core.mjs';
const require=(ok,code)=>{if(!ok)throw Error(code);};
const hashFile=async path=>{const h=createHash('sha256');for await(const chunk of createReadStream(path))h.update(chunk);return h.digest('hex');};
async function main(env){
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
 const operation=event.comment?.body?.startsWith('/turso reconcile ')?'reconcile-db':'bootstrap-db';
 const name=context(env,event,operation);
 const runs=await verifyMainCi(env,name);
 const run=runs[0];
 require(Number.isSafeInteger(run.id)&&Number.isSafeInteger(run.run_attempt)&&run.run_attempt>=1&&
  run.repository?.id===Number(env.GITHUB_REPOSITORY_ID)&&run.head_repository?.id===Number(env.GITHUB_REPOSITORY_ID)&&
  run.path==='.github/workflows/ci.yml','ci_artifact_run_mismatch');
 const artifactName='fbmn-first-schema-'+env.GITHUB_SHA+'-'+run.run_attempt;
 const api='https://api.github.com/repos/'+env.GITHUB_REPOSITORY;
 const auth={Authorization:'Bearer '+env.GH_TOKEN,Accept:'application/vnd.github+json'};
 const result=await fetch(api+'/actions/runs/'+run.id+'/artifacts?per_page=100',{headers:auth,redirect:'error',signal:AbortSignal.timeout(20000)});
 require(result.ok,'ci_artifact_list_failed');
 const payload=await result.json();
 require(Array.isArray(payload.artifacts)&&payload.total_count===payload.artifacts.length,'ci_artifact_list_incomplete');
 const matches=payload.artifacts.filter(a=>a.name===artifactName);
 require(matches.length===1,'ci_artifact_missing');
 const artifact=matches[0];
 require(Number.isSafeInteger(artifact.id)&&artifact.expired===false&&/^sha256:[a-f0-9]{64}$/.test(artifact.digest??'')&&
  Number.isSafeInteger(artifact.size_in_bytes)&&artifact.size_in_bytes>0&&artifact.size_in_bytes<=1073741824,'ci_artifact_metadata_invalid');
 // GitHub's documented artifact download redirects to a signed storage URL.
 // Authorization is sent ONLY to api.github.com, never to storage.
 const redirect=await fetch(api+'/actions/artifacts/'+artifact.id+'/zip',{headers:auth,redirect:'manual',signal:AbortSignal.timeout(20000)});
 const location=redirect.headers.get('location');
 require(redirect.status===302&&location,'ci_artifact_redirect_invalid');
 const target=new URL(location);
 // The signed redirect comes from the authenticated GitHub API. Accept its
 // HTTPS storage origin without guessing a cloud storage hostname; no GitHub
 // token is forwarded and the actual ZIP is checked against the API digest.
 require(target.protocol==='https:'&&!target.username&&!target.password&&!target.port,'ci_artifact_storage_invalid');
 const body=await fetch(target,{redirect:'error',signal:AbortSignal.timeout(180000)});
 require(body.ok&&body.body,'ci_artifact_download_failed');
 const zip=join(env.RUNNER_TEMP,'fbmn-first-schema-ci.zip');
 let size=0;
 const limited=async function*(source){for await(const chunk of source){size+=chunk.byteLength;require(size<=1073741824,'ci_artifact_size_invalid');yield chunk;}};
 await pipeline(Readable.fromWeb(body.body),limited,createWriteStream(zip,{flags:'wx'}));
 require('sha256:'+await hashFile(zip)===artifact.digest,'ci_artifact_digest_mismatch');
 const unpack=spawnSync('python3',['-c',[
  'import sys,zipfile,shutil',
  'from pathlib import Path',
  'with zipfile.ZipFile(sys.argv[1]) as z:',
  '    assert z.namelist() == ["fbmn-first-schema.tar.gz"]',
  '    entry=z.getinfo("fbmn-first-schema.tar.gz")',
  '    assert 0 < entry.file_size <= 1073741824',
  '    with z.open(entry) as src, open(sys.argv[2],"xb") as dst: shutil.copyfileobj(src,dst)',
 ].join('\n'),zip,join(env.RUNNER_TEMP,'fbmn-first-schema.tar.gz')],{encoding:'utf8',timeout:180000});
 require(unpack.status===0,'ci_artifact_zip_invalid');
 const untar=spawnSync('tar',['--no-same-owner','--no-same-permissions','-xzf',join(env.RUNNER_TEMP,'fbmn-first-schema.tar.gz'),'-C',env.RUNNER_TEMP],{encoding:'utf8',timeout:180000});
 require(untar.status===0,'ci_artifact_extract_failed');
 const plan=validatePlan(JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-plan.json'),'utf8')));
 require(plan.instance===name&&plan.sourceSha===env.GITHUB_SHA,'ci_artifact_source_mismatch');
 console.log('FBMN first-schema CI artifact verified: run '+run.id+', attempt '+run.run_attempt+', artifact '+artifact.id);
}
main(process.env).catch(error=>{const code=error?.message;console.error('FBMN artifact refused: '+(/^ci_artifact_[a-z_]+$/.test(code??'')?code:'verification_failed'));process.exitCode=1;});
