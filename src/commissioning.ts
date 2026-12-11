import type {PrismaClient} from "@prisma/client";
import {server} from "./http";
import {Fault} from "./validation";

// Initial live origin, no Super Admin identity or resolver credentials are
// implicitly granted. Only a future reviewed activation can mount controlService.
export function commissioningServer(db:PrismaClient,proof:Readonly<Record<string,unknown>>){
  const check=async()=>{if(await db.instance.count()!==0)throw Error("Registry no longer empty");};
  const s=server(async(req,path)=>{
    if(req.method==="GET"&&path==="/health")return {ok:true};
    if(req.method==="GET"&&(path==="/readyz"||path==="/api/v1/commissioning")){
      await check();return path==="/readyz"?{status:"ready"}:proof;
    }
    throw new Fault(503,"commissioning");
  });
  return {server:s,check};
}
