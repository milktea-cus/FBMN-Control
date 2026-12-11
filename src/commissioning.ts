import type {PrismaClient} from "@prisma/client";
import {server} from "./http";
import {Fault,object,exact,integer,string,instanceId} from "./validation";
import {AdminAuth} from "./admin-auth";
import {adminAuthentication} from "./service";
import {Registry} from "./registry";
import {linked} from "./registry-operations";

// Auth-only commissioning/recovery enables the configured identity's setup,
// sign-in/out and read-only registry. All business mutations remain locked.
// Populated registry recovery retains the same independently configured public
// link origin as business; never manufacture links from the Control API origin.
export function commissioningServer(db:PrismaClient,proof:Readonly<Record<string,unknown>>,admin?:AdminAuth,linkOrigin?:string){
  const check=async()=>{
    if(await db.instance.count()!==0&&(!admin||!linkOrigin))throw Error("Registry recovery requires configured link origin");
  };
  const authenticate=admin?adminAuthentication(admin):undefined;
  const registry=admin?new Registry(db,linkOrigin??admin.origin):undefined;
  const s=server(async(req,path,body,bearer)=>{
    if(req.method==="GET"&&path==="/health")return {ok:true};
    if(req.method==="GET"&&(path==="/readyz"||path==="/api/v1/commissioning")){
      await check();return path==="/readyz"?{status:"ready"}:proof;
    }
    if(admin&&authenticate&&registry&&req.method==="POST"&&path.startsWith("/admin/v1/")){
      const handled=await authenticate(req,path,body,bearer);
      if(handled!==undefined)return handled;
      if(path==="/admin/v1/list"||path==="/admin/v1/detail"){
        await admin.verify(bearer,false);
        if(!linkOrigin)await check();
        const b=object(body);
        if(path==="/admin/v1/list"){
          exact(b,Object.hasOwn(b,"filter")?["query","offset","filter"]:["query","offset"]);
          const result=await registry.list(b.query===""?"":string(b.query,80),integer(b.offset,0),Object.hasOwn(b,"filter")?string(b.filter,16):"ALL");
          return {...result,instances:result.instances.map(linked)};
        }
        exact(b,["instanceId"]);return linked(await registry.detail(instanceId(b.instanceId)));
      }
    }
    throw new Fault(503,"commissioning");
  });
  return {server:s,check};
}
