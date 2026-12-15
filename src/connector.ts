import type {PrismaClient,Instance} from "@prisma/client";
import type {RouteProjection} from "./route-projection";
import {object,exact,string,identifier,instanceId,integer,email,boolean,instant,secret,digest,matches,inventoryFor,inventoryDigest,sameTargets,invalid,conflict,denied} from "./validation";
import {audit,commandView,expected,owner,initialOwner,pendingOwner,type Owner,type PendingOwner} from "./registry";

const baseKeys=["protocolVersion","instanceId","requestId","credentialId","generation"];
const fields:Record<string,string[]>={confirm:[],enroll:["credential","schemaVersion","inventory"],rotate:["nextCredentialId","nextCredential","nextGeneration"],
  heartbeat:["schemaVersion","inventory","buildSha","apiVersion","cursor","paused","accessRevision","owner","pendingOwner"],
  sync:["schemaVersion","inventory","inventoryDigest","buildSha","apiVersion","cursor","paused","accessRevision","owner","pendingOwner"],
  "customer-invite":["ownerId"],poll:["cursor"],ack:["commandId","revision","status","errorCode"]};
export class Connector {
  constructor(readonly db:PrismaClient,readonly clock:()=>Date=()=>new Date(),readonly projection?:RouteProjection){}
  async call(endpoint:string,raw:unknown,bearer:string,linkOrigin?:string){
    const v2=endpoint==="sync-v2";
    if(v2){if(!this.projection||!linkOrigin)throw invalid();endpoint="sync";}
    if(!Object.hasOwn(fields,endpoint))throw invalid();
    const b=object(raw);exact(b,[...baseKeys,...fields[endpoint]!]);
    if(b.protocolVersion!==1)throw invalid();
    const id=instanceId(b.instanceId),requestId=identifier(b.requestId),credentialId=identifier(b.credentialId),generation=integer(b.generation);
    const auth=secret(bearer),now=this.clock();
    const header={protocolVersion:1,instanceId:id,requestId,credentialId,generation};
    let reconcile=false,lightSync=false;
    let snapshotOwner:string|null=null;
    const result=await this.db.$transaction(async tx=>{
      const n=await tx.instance.findUnique({where:{id}});
      if(!n)throw denied();
      if(endpoint==="enroll"){
        if(n.enrolledAt||n.generation!==0||generation!==1||!n.pairExpiresAt||n.pairExpiresAt<=now||!matches(auth,n.pairHash))throw denied();
        if(b.schemaVersion!==1||!sameTargets(expected(n),inventoryFor(b.inventory)))throw conflict();
        const hash=digest(secret(b.credential));
        if(matches(auth,hash))throw conflict();
        const changed=await tx.instance.updateMany({where:{id,generation:0,enrolledAt:null,pairHash:n.pairHash},data:{
          generation:1,credentialId,credentialHash:hash,pairHash:null,pairExpiresAt:null,enrolledAt:now}});
        if(changed.count!==1)throw conflict();
        await audit(tx,id,"connector","ENROLLED");
        return {...header,ok:true};
      }
      if(!n.enrolledAt||credentialId!==n.credentialId||generation!==n.generation||!matches(auth,n.credentialHash))throw denied();
      // All authenticated requests except read-only confirm and customer invitation consume an ID. The
      // client retries lost replies with fresh IDs; command ACK is independently idempotent.
      if(endpoint!=="confirm"&&endpoint!=="customer-invite"){
        // The previous per-instance expiry sweep scanned the receipt history
        // on every poll. Preserve the exact 24-hour replay window with one
        // primary-key lookup, including when cleanup has not reached an ID.
        const old=await tx.requestReceipt.findUnique({where:{instanceId_requestId:{instanceId:id,requestId}}});
        const data={fingerprint:digest(endpoint),expiresAt:new Date(now.getTime()+86400000)};
        if(old){
          if(old.expiresAt>now)throw conflict();
          const renewed=await tx.requestReceipt.updateMany({where:{instanceId:id,requestId,expiresAt:{lte:now}},data});
          if(renewed.count!==1)throw conflict();
        }else await tx.requestReceipt.create({data:{instanceId:id,requestId,...data}});
        // Global time-index range, bounded per poll/heartbeat/sync.
        // Each successful polling cycle can reclaim expired receipts even
        // without a full heartbeat. No per-instance history scan or schema change.
        if(endpoint==="heartbeat"||endpoint==="sync"||endpoint==="poll")await tx.$executeRaw`
          DELETE FROM "RequestReceipt" WHERE rowid IN (
            SELECT rowid FROM "RequestReceipt" WHERE "expiresAt" <= ${now.toISOString()}
            ORDER BY "expiresAt" LIMIT 128
          )`;
      }
      if(endpoint==="confirm")return {...header,ok:true};
      if(endpoint==="customer-invite"){
        const ownerId=identifier(b.ownerId),actual=owner(n);
        // Heartbeat freshness is monitoring, not route revocation.
        // The authenticated NPP API independently checks the local Owner.
        if(!linkOrigin||!n.lastHeartbeat||!actual?.active||actual.id!==ownerId||
          n.actualPaused||n.desiredPaused||n.heartbeatCursor!==n.cursor||pendingOwner(n))return {...header,ok:true,invite:null};
        const route=await tx.routeCode.findFirst({where:{instanceId:id},orderBy:{revision:"desc"}});
        if(!route||route.state!=="ACTIVE")return {...header,ok:true,invite:null};
        // With independent storage configured, never distribute a link that
        // the Resolver has already fenced or retired. Keep auth in this tx.
        if(this.projection){
          const snapshot=await this.projection.directory.invitation(id,ownerId,linkOrigin);
          const invite=snapshot?.invite;
          return {...header,ok:true,invite:invite?.code===route.code&&invite.revision===route.revision?invite:null};
        }
        return {...header,ok:true,invite:{code:route.code,revision:route.revision,link:linkOrigin+"/npp/"+route.code}};
      }
      if(endpoint==="rotate"){
        const nextCredentialId=identifier(b.nextCredentialId),nextGeneration=integer(b.nextGeneration),hash=digest(secret(b.nextCredential));
        if(nextGeneration!==generation+1||nextCredentialId===credentialId||hash===n.credentialHash)throw conflict();
        const changed=await tx.instance.updateMany({where:{id,credentialId,generation},data:{credentialId:nextCredentialId,credentialHash:hash,generation:nextGeneration}});
        if(changed.count!==1)throw conflict();
        await audit(tx,id,"connector","ROTATED",{generation:nextGeneration});
        return {...header,ok:true,nextCredentialId};
      }
      const nextCommand=async(cursor:number)=>{
        if(cursor!==n.cursor)throw conflict();
        const next=await tx.command.findUnique({where:{instanceId_revision:{instanceId:id,revision:cursor+1}}});
        // Expired commands still need a durable FAILED receipt; never skip revisions.
        if(next&&next.status!=="PENDING")throw conflict();
        return next?commandView(next):null;
      };
      if(endpoint==="heartbeat"||endpoint==="sync"){
        if(b.schemaVersion!==1||b.apiVersion!==1||typeof b.buildSha!=="string"||!/^[a-f0-9]{40}$/.test(b.buildSha))throw invalid();
        const full=endpoint==="heartbeat"||b.inventory!==null;
        const inventory=full?inventoryFor(b.inventory):null;
        if((inventory&&!sameTargets(expected(n),inventory))||integer(b.cursor,0)!==n.cursor)throw conflict();
        if(endpoint==="sync"){
          if(typeof b.inventoryDigest!=="string"||!/^[a-f0-9]{64}$/.test(b.inventoryDigest))throw invalid();
          if(inventory&&inventoryDigest(inventory)!==b.inventoryDigest)throw conflict();
        }
        const paused=boolean(b.paused),accessRevision=integer(b.accessRevision);
        if(accessRevision<n.accessRevision)throw conflict();
        let actual:Owner|null=null,pending:PendingOwner|null=null;
        if(b.owner!==null){
          const v=object(b.owner);exact(v,["id","email","active"]);actual={id:identifier(v.id),email:email(v.email),active:boolean(v.active)};
        }
        if(b.pendingOwner!==null){
          const v=object(b.pendingOwner);exact(v,["commandId","expiresAt"]);
          pending={commandId:identifier(v.commandId),expiresAt:instant(v.expiresAt).toISOString()};
          if(full){
            const cmd=await tx.command.findUnique({where:{id:pending.commandId}});
            if(!cmd||cmd.instanceId!==id||cmd.status!=="APPLIED"||!["OWNER_INVITE","OWNER_REPLACE"].includes(cmd.type)||
              JSON.parse(cmd.payloadJson).claimUntil!==pending.expiresAt)throw conflict();
          }
        }
        const previous=owner(n);
        snapshotOwner=actual?.id??null;
        if(!full){
          // Credit freshness only when the current authenticated inventory
          // digest attests to the same validated configuration AND that
          // configuration still matches the registry's expected targets.
          // A change or missing attestation requires a full heartbeat.
          const observed=n.observedJson?inventoryFor(JSON.parse(n.observedJson)):null;
          if(!n.lastHeartbeat||!observed||inventoryDigest(observed)!==b.inventoryDigest||
            !sameTargets(expected(n),observed)||n.buildSha!==b.buildSha||n.heartbeatCursor!==n.cursor||
            paused!==n.actualPaused||accessRevision!==n.accessRevision||
            JSON.stringify(actual)!==JSON.stringify(previous)||JSON.stringify(pending)!==JSON.stringify(pendingOwner(n)))
            return {...header,ok:true,needsHeartbeat:true,command:null};
          await tx.instance.update({where:{id},data:{lastHeartbeat:now}});
          lightSync=true;
          return {...header,ok:true,needsHeartbeat:false,command:await nextCommand(n.cursor)};
        }
        const first=!n.lastHeartbeat&&n.cursor===0;
        const attested=initialOwner(n);
        if(first){
          if(!paused||pending)throw conflict();
          if(attested){
            if(Date.parse(attested.expiresAt)<=now.getTime()||!actual||actual.id!==attested.id||
              actual.email!==attested.email||actual.active!==attested.active)throw conflict();
            await audit(tx,id,"connector","INITIAL_OWNER_OBSERVED",{ownerId:actual.id,active:actual.active});
          }else if(actual)throw conflict();
        }else if(actual?.id!==previous?.id){
          // An actual new Owner must correspond to a previously acknowledged,
          // exact-email invitation, never a free-form assertion from another NPP.
          if(!actual)throw conflict();
          const latest=await tx.command.findFirst({where:{instanceId:id,type:{in:["OWNER_INVITE","OWNER_REPLACE"]},status:"APPLIED"},orderBy:{revision:"desc"}});
          if(!latest||JSON.parse(latest.payloadJson).email!==actual.email||JSON.parse(latest.payloadJson).expectedOwnerId!==(previous?.id??null))throw conflict();
          await audit(tx,id,"connector","OWNER_OBSERVED",{commandId:latest.id,ownerId:actual.id});
        }else if(actual&&previous&&actual.email!==previous.email)throw conflict();
        await tx.instance.update({where:{id},data:{observedJson:JSON.stringify(inventory),lastHeartbeat:now,buildSha:b.buildSha,
          actualPaused:paused,accessRevision,heartbeatCursor:n.cursor,ownerJson:actual?JSON.stringify(actual):null,pendingOwnerJson:pending?JSON.stringify(pending):null,
          ...(first?{initialOwnerJson:null}:{})}});
        if(this.projection){
          reconcile=true;
          if(first||paused!==n.actualPaused||accessRevision!==n.accessRevision||n.heartbeatCursor!==n.cursor||
            JSON.stringify(actual)!==JSON.stringify(previous)||JSON.stringify(pending)!==JSON.stringify(pendingOwner(n)))await this.projection.fence(id);
        }
        if(endpoint==="sync")return {...header,ok:true,needsHeartbeat:false,command:await nextCommand(n.cursor)};
        return {...header,ok:true};
      }
      if(endpoint==="poll")return {...header,ok:true,command:await nextCommand(integer(b.cursor,0))};
      if(endpoint==="ack"){
        const commandId=identifier(b.commandId),revision=integer(b.revision),status=string(b.status,16);
        const errorCode=b.errorCode===null?null:identifier(b.errorCode);
        if(!["APPLIED","FAILED"].includes(status)||(status==="APPLIED")!==(errorCode===null))throw invalid();
        if(errorCode&&!["expired","access_revision_conflict","owner_not_ready","owner_conflict","owner_identity_conflict"].includes(errorCode))throw invalid();
        const cmd=await tx.command.findUnique({where:{id:commandId}});
        if(!cmd||cmd.instanceId!==id||cmd.revision!==revision)throw conflict();
        if(cmd.status!=="PENDING"){
          if(cmd.status!==status||cmd.errorCode!==errorCode)throw conflict();
          return {...header,ok:true};
        }
        if(revision!==n.cursor+1)throw conflict();
        const moved=await tx.instance.updateMany({where:{id,cursor:revision-1},data:{cursor:revision}});
        if(moved.count!==1)throw conflict();
        await tx.command.update({where:{id:commandId},data:{status,errorCode,ackAt:now}});
        await audit(tx,id,"connector","COMMAND_ACK",{commandId,revision,status,errorCode});
        if(this.projection){await this.projection.fence(id);reconcile=true;}
        return {...header,ok:true};
      }
      throw invalid();
    },{timeout:10000});
    // A queued command already fenced the route before committing. Do not
    // wait for optional directory reads/reconciliation to deliver it.
    if("command" in result&&result.command!==null)return v2?{...result,invitationSnapshot:null}:result;
    // A post-commit projection failure must not hide a valid Registry response.
    // Pre-commit authority fences above remain mandatory; never bypass them.
    let invitationSnapshot=null;
    if(this.projection)try{
      if(reconcile||lightSync&&(await this.projection.directory.get(id))?.fenced)await this.projection.reconcile(id);
      if(v2&&"needsHeartbeat" in result&&result.needsHeartbeat===false){
        const snapshot=await this.projection.directory.invitation(id,snapshotOwner,linkOrigin!);
        // The directory read follows the Registry transaction. Recheck the
        // same credential after reading so a superseded in-flight request
        // cannot observe an invitation published after its rotation.
        const current=await this.db.instance.findUnique({where:{id}});
        if(current?.enrolledAt&&current.credentialId===credentialId&&current.generation===generation&&matches(auth,current.credentialHash))
          invitationSnapshot=snapshot;
      }
    }catch{
      console.warn("FBMN_RESOLVER_PROJECTION_UNAVAILABLE");
    }
    return v2?{...result,invitationSnapshot}:result;
  }
}
