import type {PrismaClient} from "@prisma/client";
import {expected,owner,pendingOwner,getInstance} from "./registry";
import {ResolverDirectory,RouteHistoryConflict,ownerBinding,type DirectorySnapshot,type PublicRoute} from "./resolver-directory";
import {instanceId,checkedOrigin,readyInventory,missing,conflict} from "./validation";

// All authority changes acquire the Control DB write lock by doing their
// existing registry write, then fence the independent directory before commit.
// Reconciliation takes that same lock and publishes only committed registry
// state with a directory CAS. No distributed lock lease or wall-clock ordering.
export class RouteProjection{
  constructor(readonly db:PrismaClient,readonly directory:ResolverDirectory){}
  fence(id:string){return this.directory.fence(id);}
  retireAndFence(id:string,retired:{code:string;revision:number},expectedVersion:number){return this.directory.retireAndFence(id,retired,expectedVersion);}
  async reconcile(id:string){
    instanceId(id);
    await this.directory.ready();
    return this.db.$transaction(async tx=>{
      const locked=await tx.$executeRawUnsafe('UPDATE "Instance" SET "verifiedAt"="verifiedAt" WHERE "id"=?',id);
      if(locked!==1)throw missing();
      const stored=await this.directory.get(id),version=stored?.version??0;
      const n=await getInstance(tx,id),latest=await tx.routeCode.findFirst({where:{instanceId:id},orderBy:{revision:"desc"}});
      if(!latest||!["PENDING","ACTIVE","REVOKED"].includes(latest.state))throw conflict();
      const actual=owner(n),pending=await tx.command.findFirst({where:{instanceId:id,status:"PENDING"},select:{id:true}});
      let route:PublicRoute|null=null;
      if(latest.state==="ACTIVE"&&n.enrolledAt&&n.lastHeartbeat&&actual?.active&&!pendingOwner(n)&&!n.actualPaused&&!n.desiredPaused&&n.heartbeatCursor===n.cursor&&!pending){
        const m=readyInventory(expected(n)),issuer=String(m.neonAuthUrl).replace(/\/$/,"");
        route={status:"active",instanceId:id,code:latest.code,name:String(m.displayName),apiOrigin:checkedOrigin(m.apiOrigin),
          authOrigin:checkedOrigin(new URL(issuer).origin),authIssuer:issuer,imageOrigin:checkedOrigin(m.imageOrigin),
          revision:latest.revision,protocolVersion:1,apiVersion:1,...(n.logoKey?{logoKey:n.logoKey}:{})};
      }
      const snapshot:DirectorySnapshot={instanceId:id,revision:latest.revision,code:latest.code,
        state:latest.state as DirectorySnapshot["state"],route,ownerKey:route&&actual?ownerBinding(id,actual.id):null};
      try{await this.directory.publish(snapshot,version);return true;}
      catch(error){
        if(!(error instanceof RouteHistoryConflict))throw error;
        // A restored older Registry must never revive a retired code. Keep
        // only this NPP fenced; other tenants and the management API stay up.
        if(!stored?.fenced)await this.directory.fence(id);
        console.warn('FBMN_RESOLVER_ROUTE_HISTORY_CONFLICT '+id);
        return false;
      }
    },{timeout:10000});
  }
  async bootstrap(){
    await this.directory.ready();
    const rows=await this.db.instance.findMany({select:{id:true},orderBy:{id:"asc"},take:1001});
    if(rows.length>1000)throw conflict();
    for(const row of rows)await this.reconcile(row.id);
    // A Registry restore can also omit instances created after the backup.
    // Do not keep their public routes active after bootstrap.
    const ids=new Set(rows.map(row=>row.id));
    const retained=(await this.directory.db.execute('SELECT instance_id,fenced FROM resolver_routes')).rows;
    for(const row of retained){
      const id=instanceId(row.instance_id);
      if(ids.has(id)||row.fenced===1)continue;
      await this.db.$transaction(async tx=>{
        // A write statement acquires the same lock even when no row matches.
        // Bootstrap can run after listen; do not use the stale list as authority.
        const found=await tx.$executeRawUnsafe('UPDATE "Instance" SET "verifiedAt"="verifiedAt" WHERE "id"=?',id);
        if(found===0)await this.directory.fence(id);
      },{timeout:10000});
    }
  }
}
