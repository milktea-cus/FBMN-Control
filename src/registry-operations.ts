import type {PrismaClient} from "@prisma/client";
import {audit,expected,owner,pendingOwner,getInstance,type Actor} from "./registry";
import {Fault,object,exact,instanceId,inventoryFor,readyInventory,checkedOrigin,digest,invalid,type Metadata} from "./validation";

// Public metadata only. A profile never contains a provider token, pairing code,
// encrypted connector credential, session, password, or signing private key.
export function onboardingFiles(id:string,raw:unknown,controlOrigin:string){
  instanceId(id);checkedOrigin(controlOrigin);
  const m=readyInventory(inventoryFor(raw));
  if(!m.prismaWorkspaceId||!m.repoOwnerType||!m.releaseActorId)throw new Fault(409,"onboarding_metadata_missing");
  if([m.apiOrigin,m.pagesOrigin,m.imageOrigin,m.releaseOrigin,new URL(String(m.neonAuthUrl)).origin].includes(controlOrigin))throw invalid();
  const manifest={schemaVersion:1,instanceId:id,displayName:m.displayName,productionEnabled:false,
    repository:{fullName:m.repoFullName,id:m.repoId,ownerId:m.repoOwnerId,issue:m.releaseIssue,ownerType:m.repoOwnerType,releaseActorId:m.releaseActorId},
    backend:{prismaProjectId:m.prismaProjectId,prismaServiceId:m.prismaServiceId,apiOrigin:m.apiOrigin,tursoUrl:m.tursoUrl,neonAuthUrl:m.neonAuthUrl},
    cloudflare:{accountId:m.cloudflareAccountId,pagesProject:m.pagesProject,pagesOrigin:m.pagesOrigin,imageWorker:m.imageWorker,
      imageOrigin:m.imageOrigin,imageBucket:m.imageBucket,releaseWorker:m.releaseWorker,releaseOrigin:m.releaseOrigin,releaseBucket:m.releaseBucket},
    admin:{applicationId:m.adminApplicationId,signerSha256:m.adminSignerSha256,firebaseProjectId:m.firebaseAdminProjectId,firebaseAppId:m.firebaseAdminAppId},
    connector:{protocolVersion:1,enabled:false,origin:controlOrigin}};
  const profile={schemaVersion:1,instanceId:id,controlOrigin,inventory:m};
  return {schemaVersion:1,instanceId:id,productionEnabled:false,
    files:{"config/instance.json":manifest,"backend/instance.public.json":profile},
    secretInputs:["TURSO_AUTH_TOKEN","FBMN_CONTROL_WRAP_KEY","FBMN_CONTROL_ENROLLMENT_SECRET","FBMN_CUSTOMER_RELAY_TOKEN"],
    protectedPublicInputs:["FBMN_CONTROL_ORIGIN","FBMN_CUSTOMER_RELAY_ORIGIN"],
    note:"Existing auth/email/push/signing secrets are configured separately. Enrollment expires and is removed after pairing. Relay token is scoped to this NPP; trusted origins come from independently verified deployment policy. Never commit secrets. Production remains locked."};
}

export function providerLinks(raw:unknown){
  const m=inventoryFor(raw),cf="https://dash.cloudflare.com/"+m.cloudflareAccountId;
  return {repo:"https://github.com/"+m.repoFullName,issue:"https://github.com/"+m.repoFullName+"/issues/"+m.releaseIssue,
    // A project ID is not a workspace ID. Old records without workspace metadata
    // fall back to the provider home rather than a fabricated dashboard URL.
    prisma:m.prismaWorkspaceId?"https://console.prisma.io/"+m.prismaWorkspaceId+"/"+m.prismaProjectId:"https://console.prisma.io/",
    turso:"https://app.turso.tech/",cloudflare:cf,pages:cf+"/pages",r2:cf+"/r2/overview",workers:cf+"/workers-and-pages",
    neon:"https://console.neon.tech/app/projects/"+m.neonProjectId,
    firebase:"https://console.firebase.google.com/project/"+m.firebaseAdminProjectId+"/overview"};
}
export function linked<T extends {inventory:Metadata}>(record:T){return {...record,console:providerLinks(record.inventory)};}

export class RegistryOperations{
  constructor(readonly db:PrismaClient,readonly controlOrigin:string,readonly clock:()=>Date=()=>new Date()){}
  async onboarding(id:string,actor:Actor){
    return this.db.$transaction(async tx=>{
      const n=await getInstance(tx,id),result=onboardingFiles(id,expected(n),this.controlOrigin);
      await audit(tx,id,actor.subject,"ONBOARDING_EXPORTED");
      return result;
    });
  }
  async export(raw:unknown,actor:Actor){
    const b=object(raw);exact(b,["instanceId"]);
    const id=b.instanceId===null?null:instanceId(b.instanceId);
    return this.db.$transaction(async tx=>{
      const rows=id?[await getInstance(tx,id)]:await tx.instance.findMany({orderBy:{id:"asc"},take:1001});
      if(rows.length>1000)throw new Fault(413,"export_too_large");
      const entries=[];
      for(const n of rows){
        const routes=await tx.routeCode.findMany({where:{instanceId:n.id},orderBy:{revision:"asc"},take:10001,
          select:{code:true,state:true,revision:true}});
        if(routes.length>10000)throw new Fault(413,"export_too_large");
        entries.push({instanceId:n.id,inventory:expected(n),verificationRef:n.evidence,contact:n.contact,logoKey:n.logoKey,
          observed:n.observedJson?inventoryFor(JSON.parse(n.observedJson)):null,
          owner:owner(n),pendingOwner:pendingOwner(n),routes,
          state:{enrolled:!!n.enrolledAt,actualPaused:n.actualPaused,desiredPaused:n.desiredPaused,
            accessRevision:n.accessRevision,cursor:n.cursor,heartbeatCursor:n.heartbeatCursor,
            heartbeat:n.lastHeartbeat?.toISOString()??null,buildSha:n.buildSha}});
      }
      const snapshot={schemaVersion:1,kind:"fbmn-registry-metadata",exportedAt:this.clock().toISOString(),count:entries.length,entries};
      const serialized=JSON.stringify(snapshot);
      // Keep the response below the Android client's 4 MiB cap. Fail explicitly;
      // an individual NPP export remains available rather than truncating backup data.
      if(Buffer.byteLength(serialized,"utf8")>3*1024*1024)throw new Fault(413,"export_too_large");
      for(const n of rows)await audit(tx,n.id,actor.subject,"REGISTRY_EXPORTED",{scope:id===null?"ALL":"INSTANCE"});
      return {snapshot,sha256:digest(serialized),recovery:"Metadata reference only. For live recovery restore an independently protected database backup; do not import credentials or activate routes from this export."};
    });
  }
}
