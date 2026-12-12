// Read-only diagnosis of the one retained recovery that passed configuration
// proof but returned 502. No deploy, promotion, stop, schema write or credential
// rotation. Values remain in memory/stdin; only fixed stage codes are emitted.
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
const expected={source:'e48f34c9836a901dba5198618b5044acd2387355',service:'cps_mzp3zeom4lzm4lze5j4c71y3',
 project:'proj_ljz0slruw02mndemnp92loz2',live:'cpv_clwfyj20fqn0koq039h5qpvs',recovery:'cpv_z4rswcn4gdflevlun9co2mzt'};
const required=['DATABASE_URL','TURSO_AUTH_TOKEN','FBMN_PRODUCTION_ENABLED','FBMN_EXPECTED_TURSO_URL','FBMN_CONTROL_ORIGIN'];
const optional=['TURSO_DATABASE_URL','FBMN_BUILD_SHA','PORT','NEON_AUTH_BASE_URL','FBMN_AUTH_ORIGIN','FBMN_IMAGE_ORIGIN',
 'FBMN_INSTANCE_ID','FBMN_ADMIN_FIREBASE_PROJECT_ID','FBMN_CONTROL_INVENTORY_JSON',
 'FBMN_EXPECTED_NEON_AUTH_URL','FBMN_EXPECTED_AUTH_ORIGIN','FBMN_EXPECTED_IMAGE_ORIGIN'];
const phases=new Set(['imports','configuration','schema','orm','complete']);
const codes=new Set(['started','ok','timeout','failed','P1000','P1001','P1002','P1003','P1010','P2021','P2022','SQLITE_AUTH','SQLITE_BUSY','SQLITE_CANTOPEN','HRANA_PROTO_ERROR','SERVER_ERROR','FETCH_FAILED']);
const need=(ok)=>{if(!ok)throw Error('order_inspection_refused');};
export function inspectionEnvironment(snapshot){
 need(snapshot&&typeof snapshot==='object'&&!Array.isArray(snapshot));
 const result={};
 for(const k of required){need(typeof snapshot[k]==='string'&&snapshot[k].length>0&&snapshot[k].length<=16384);result[k]=snapshot[k];}
 for(const k of optional)if(snapshot[k]!==undefined&&snapshot[k]!==null){need(typeof snapshot[k]==='string'&&snapshot[k].length<=16384);result[k]=snapshot[k];}
 need(result.DATABASE_URL==='libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io');
 need(result.FBMN_CONTROL_ORIGIN==='https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build');
 return result;
}
export function inspectionFrames(raw){
 const result=[];
 for(const line of String(raw??'').split(/\r?\n/)){
  let x;try{x=JSON.parse(line);}catch{continue;}
  if(!x||Object.keys(x).sort().join(',')!=='code,phase'||!phases.has(x.phase)||!codes.has(x.code))continue;
  result.push({phase:x.phase,code:x.code});
 }
 return result.slice(-10);
}
export function inspectionComplete(status,frames){
 return status===0&&frames.at(-1)?.phase==='complete'&&frames.at(-1)?.code==='ok'&&
  ['imports','configuration','schema','orm'].every(phase=>frames.some(x=>x.phase===phase&&x.code==='ok'));
}
async function child(){
 let phase='imports',client,db;
 const report=code=>console.log(JSON.stringify({phase,code}));
 const run=async(next,fn)=>{phase=next;report('started');let timer;try{
  const result=await Promise.race([fn(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('inspection_timeout')),10000);})]);
  report('ok');return result;
 }finally{clearTimeout(timer);}};
 try{
  const input=JSON.parse(readFileSync(0,'utf8')),app=resolve(process.argv[3]);
  const env=inspectionEnvironment(input),require=createRequire(join(app,'package.json'));
  const runtime=await run('imports',()=>import(pathToFileURL(join(app,'order-runtime-boot.mjs')).href));
  const plan=JSON.parse(readFileSync(join(app,'plan.json'),'utf8'));
  const profile=JSON.parse(readFileSync(join(app,'dist/instance.public.json'),'utf8'));
  need(plan.sourceSha===expected.source&&plan.instance==='fbmn-order');
  const config=await run('configuration',async()=>runtime.checkedConfig(env,plan,profile,'recovery'));
  await run('schema',async()=>{const {createClient}=require('@libsql/client/web');client=createClient(config.db);await runtime.verifyExistingOrderSchema(client,plan);client.close();client=null;});
  await run('orm',async()=>{db=require('./dist/src/db.js').createDb(config.config);await runtime.recoveryServer(db,plan).check();await db.$disconnect();db=null;});
  phase='complete';report('ok');
 }catch(error){report(error?.message==='inspection_timeout'?'timeout':codes.has(error?.code)?error.code:'failed');process.exitCode=1;}
 finally{try{client?.close();}catch{};try{await db?.$disconnect();}catch{}}
}
async function main(env){
 need(env.GITHUB_REPOSITORY==='milktea-cus/FBMN-Control'&&env.GITHUB_REPOSITORY_ID==='1489891113'&&env.GITHUB_ACTOR_ID==='301684921'&&env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_RUN_ATTEMPT==='1');
 const auth=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-policy.json'),'utf8'));
 const order=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-order-handoff-policy.json'),'utf8'));
 need(auth.operation==='order-handoff'&&auth.sourceSha===env.GITHUB_SHA&&order.controlSha===env.GITHUB_SHA&&order.orderSha===expected.source);
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
 need(event.comment?.body==='/prepare fbmn order '+env.GITHUB_SHA);
 const token=env.FBMN_PRISMA_PROVISION_TOKEN,gt=env.FBMN_GITHUB_CONFIG_TOKEN;
 need(typeof token==='string'&&token.length>=20&&typeof gt==='string'&&gt.length>=20);
 const receiptResponse=await fetch('https://api.github.com/repos/milktea-cus/FBMN-Control/environments/fbmn-instance-production/variables/FBMN_ORDER_ACTIVATION_RECEIPT',{
  redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+gt,Accept:'application/vnd.github+json'}});
 need(receiptResponse.ok);const receipt=JSON.parse((await receiptResponse.json()).value);
 need(receipt.sourceSha===expected.source&&receipt.recovery===expected.recovery&&receipt.business===null);
 const {ComputeClient}=await import('@prisma/compute-sdk'),{createManagementApiClient}=await import('@prisma/management-api-sdk');
 const sdk=new ComputeClient(createManagementApiClient({token}));
 const app=await sdk.showApp({appId:expected.service}),deployment=await sdk.showDeployment({deploymentId:expected.recovery});
 need(app.isOk()&&app.value.id===expected.service&&app.value.projectId===expected.project&&app.value.latestDeploymentId===expected.live);
 need(deployment.isOk()&&deployment.value.id===expected.recovery&&deployment.value.serviceId===expected.service&&deployment.value.status!=='stopped');
 const snapshot=inspectionEnvironment(deployment.value.envVars);
 for(const runtime of ['node','bun']){
  const output=spawnSync(runtime,[new URL(import.meta.url).pathname,'child',join(env.RUNNER_TEMP,'fbmn-production-api')],{
   env:{PATH:env.PATH,HOME:env.RUNNER_TEMP},input:JSON.stringify(snapshot),encoding:'utf8',timeout:45000,maxBuffer:65536});
  const frames=inspectionFrames(output.stdout);
  console.log('FBMN Order read-only runtime inspection '+JSON.stringify({runtime,version:expected.recovery,
   completed:inspectionComplete(output.status,frames),phases:frames}));
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 (process.argv[2]==='child'?child():main(process.env)).catch(()=>{console.error('FBMN_ORDER_READONLY_INSPECTION_UNAVAILABLE');process.exitCode=1;});
}
