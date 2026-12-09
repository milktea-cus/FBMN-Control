import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {once} from "node:events";
import {createDb} from "../src/db";
import {Registry} from "../src/registry";
import {Connector} from "../src/connector";
import {RegistryOperations,onboardingFiles,providerLinks} from "../src/registry-operations";
import {AdminAuth} from "../src/admin-auth";
import {controlService,resolverService} from "../src/service";
import {inventoryFor,newSecret,digest,type Metadata} from "../src/validation";

const actor={subject:"operator",email:"operator@example.com"};
const origin="https://control.example.com";
function inventory(id:string):Metadata{
  const a=id==="npp-a";
  return {repoId:a?101:102,repoOwnerId:100,releaseIssue:2,repoFullName:"fixture/"+id,repoOwnerType:"User",releaseActorId:100,
    displayName:id,prismaWorkspaceId:"workspace-fixture",prismaProjectId:"prisma-"+id,prismaServiceId:"service-"+id,
    apiOrigin:"https://api-"+id+".example.com",tursoUrl:"libsql://"+id+".turso.io",
    neonAuthUrl:"https://ep-"+id+".neonauth.us-east-1.aws.neon.build/neondb/auth",neonProjectId:"neon-"+id,
    databaseProjectId:"group-"+id,databaseId:"db-"+id,cloudflareAccountId:"a".repeat(32),
    pagesProject:id,pagesOrigin:"https://"+id+".pages.dev",imageWorker:"img-"+id,imageBucket:"img-"+id,
    imageOrigin:"https://img-"+id+".example.com",releaseWorker:"apk-"+id,releaseBucket:"apk-"+id,
    releaseOrigin:"https://apk-"+id+".example.com",adminApplicationId:"vn.fbmn."+id.replace("-",""),
    adminSignerSha256:(a?"a":"b").repeat(64),firebaseAdminProjectId:"firebase-"+id,
    firebaseAdminAppId:"1:"+(a?"100000":"200000")+":android:abcdef1234567890"};
}

test("onboarding uses one validated inventory, preserves all release locks and correct provider dashboards",()=>{
  const m=inventory("npp-a");
  const result=onboardingFiles("npp-a",m,origin);
  const manifest=result.files["config/instance.json"],profile=result.files["backend/instance.public.json"];
  assert.equal(manifest.productionEnabled,false);assert.equal(manifest.connector.enabled,false);
  assert.equal(manifest.repository.ownerType,"User");assert.equal(manifest.repository.releaseActorId,100);
  assert.equal(manifest.backend.tursoUrl,m.tursoUrl);assert.equal(profile.inventory.neonProjectId,m.neonProjectId);
  assert.equal(profile.inventory.databaseId,m.databaseId);assert.equal(profile.controlOrigin,origin);
  assert.equal(providerLinks(m).prisma,"https://console.prisma.io/workspace-fixture/prisma-npp-a");
  const {prismaWorkspaceId:_,...old}=m;
  assert.equal(providerLinks(old).prisma,"https://console.prisma.io/");
  assert.throws(()=>onboardingFiles("npp-a",old,origin));
  assert.throws(()=>inventoryFor({...m,repoOwnerType:"User",releaseActorId:200}));
  assert.throws(()=>inventoryFor({...m,repoOwnerType:"Organization",releaseActorId:100}));
  assert.doesNotThrow(()=>inventoryFor({...m,repoOwnerType:"Organization",releaseActorId:200}));
  for(const key of ["dbToken","TURSO_AUTH_TOKEN","credentialBox","pairHash","privateKey"])
    assert.throws(()=>onboardingFiles("npp-a",{...m,[key]:newSecret()},origin));
  assert.throws(()=>onboardingFiles("npp-a",m,String(m.apiOrigin)));
  assert.throws(()=>onboardingFiles("npp-a",m,origin+"?token=x"));
  assert.throws(()=>onboardingFiles("npp-a",{...m,prismaWorkspaceId:"workspace?token=x"},origin));
});

test("Registry export is a coherent allowlisted snapshot, checksummed, recent-auth-only and never a credential backup",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"fbmn-export-")),url="file:"+join(dir,"registry.db");
  const migration=spawnSync(process.execPath,["node_modules/prisma/build/index.js","migrate","deploy"],{env:{...process.env,DATABASE_URL:url},encoding:"utf8"});
  assert.equal(migration.status,0,migration.stderr);
  const db=createDb(url),registry=new Registry(db,"https://links.example.com"),operations=new RegistryOperations(db,origin);
  const lookup=newSecret();
  const auth=new AdminAuth("https://ep-control.neonauth.us-east-1.aws.neon.build/neondb/auth",origin,[actor],async(_input,init)=>{
    const token=new Headers(init?.headers).get("cookie")??"";
    if(!token.endsWith("fresh.signed")&&!token.endsWith("stale.signed"))return Response.json(null);
    return Response.json({user:{id:actor.subject,email:actor.email,emailVerified:true},session:{userId:actor.subject,
      createdAt:new Date(Date.now()-(token.endsWith("stale.signed")?400000:1000)).toISOString(),expiresAt:new Date(Date.now()+600000).toISOString()}});
  });
  const server=controlService(registry,new Connector(db),auth,lookup);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const local="http://127.0.0.1:"+address.port;
  const resolver=resolverService(origin,lookup,(input,init)=>fetch(String(input).replace(origin,local),init));
  resolver.listen(0,"127.0.0.1");await once(resolver,"listening");
  const ra=resolver.address();assert.ok(ra&&typeof ra!=="string");
  const post=(base:string,action:string,body:object,token?:string)=>fetch(base+"/admin/v1/"+action,{method:"POST",
    headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body)});
  try{
    for(const id of ["npp-b","npp-a"])await registry.create({instanceId:id,inventory:inventory(id),verificationRef:"fixture-"+id,logoKey:null,contact:null},actor);
    const pair=await registry.pairing("npp-a",actor);
    const stored=await db.instance.findUniqueOrThrow({where:{id:"npp-a"}});
    const result=await operations.export({instanceId:null},actor);
    assert.equal(result.snapshot.kind,"fbmn-registry-metadata");assert.equal(result.snapshot.count,2);
    assert.deepEqual(result.snapshot.entries.map(n=>n.instanceId),["npp-a","npp-b"]);
    assert.equal(result.sha256,digest(JSON.stringify(result.snapshot)));
    const serialized=JSON.stringify(result);
    for(const secret of [pair.enrollmentSecret,stored.pairHash!,lookup])assert.ok(!serialized.includes(secret));
    for(const key of ["pairHash","credentialHash","credentialBox","pairExpiresAt","sessionToken","requestReceipt"])
      assert.ok(!serialized.includes('"'+key+'"'));
    assert.match(result.recovery,/Metadata reference only/);
    assert.equal((await operations.export({instanceId:"npp-b"},actor)).snapshot.count,1);
    await assert.rejects(operations.export({instanceId:null,includeSecrets:true},actor));
    assert.equal((await post(local,"export",{instanceId:null})).status,401);
    assert.equal((await post(local,"export",{instanceId:null},"stale.signed")).status,403);
    assert.equal((await post(local,"onboarding",{instanceId:"npp-a"},"stale.signed")).status,403);
    let response=await post(local,"export",{instanceId:null},"fresh.signed");
    assert.equal(response.status,200);assert.match(response.headers.get("cache-control")??"",/no-store/);
    const exported=await response.json();assert.equal(exported.sha256,digest(JSON.stringify(exported.snapshot)));
    response=await post(local,"onboarding",{instanceId:"npp-a"},"fresh.signed");
    assert.equal(response.status,200);assert.equal((await response.json()).files["config/instance.json"].productionEnabled,false);
    response=await post(local,"detail",{instanceId:"npp-a"},"fresh.signed");
    assert.equal((await response.json()).console.prisma,"https://console.prisma.io/workspace-fixture/prisma-npp-a");
    assert.equal((await post("http://127.0.0.1:"+ra.port,"export",{instanceId:null},"fresh.signed")).status,404);
    assert.ok(await db.audit.count({where:{kind:"REGISTRY_EXPORTED"}})>0);
    assert.equal((await db.instance.findUniqueOrThrow({where:{id:"npp-a"}})).pairHash,stored.pairHash);
    assert.equal(await db.command.count(),0);
  }finally{
    await new Promise<void>(resolve=>{resolver.close(()=>resolve());resolver.closeAllConnections();});
    await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});
    await db.$disconnect();rmSync(dir,{recursive:true,force:true});
  }
});
