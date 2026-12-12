import {Registry} from "./registry";
import {Connector} from "./connector";
import {AdminAuth,type AccountAction} from "./admin-auth";
import {RegistryOperations,linked} from "./registry-operations";
import {server,Limiter} from "./http";
import {object,exact,instanceId,integer,string,secret,digest,matches,denied,missing} from "./validation";
export {resolverService} from "./resolver";
const accountActions:readonly AccountAction[]=["request-verification","verify-email","request-password-reset","reset-password"];
export function adminAuthentication(admin:AdminAuth){
  const loginLimit=new Limiter();
  return async(req:import("node:http").IncomingMessage,path:string,body:unknown,bearer:string|undefined)=>{
    const accountAction=accountActions.find(action=>path==="/admin/v1/"+action);
    if(accountAction){
      if(bearer!==undefined)throw denied();
      loginLimit.check(req.socket.remoteAddress??"unknown",60);
      return admin.accountAction(accountAction,body);
    }
    if(path==="/admin/v1/sign-in"){
      if(bearer!==undefined)throw denied();
      loginLimit.check(req.socket.remoteAddress??"unknown",60);
      return admin.signIn(body);
    }
    if(path==="/admin/v1/sign-out"){exact(object(body),[]);return admin.signOut(bearer);}
    return undefined;
  };
}
export function controlService(registry:Registry,connector:Connector,admin:AdminAuth,resolverSecret:string,proof?:Readonly<Record<string,unknown>>){
  const hash=digest(secret(resolverSecret));
  const authenticateAdmin=adminAuthentication(admin);
  const operations=new RegistryOperations(registry.db,admin.origin,registry.clock);
  return server(async(req,path,body,bearer)=>{
    if(req.method==="GET"&&path==="/health")return {ok:true};
    if(proof&&req.method==="GET"&&(path==="/readyz"||path==="/api/v1/commissioning")){
      await registry.db.instance.count();
      return path==="/readyz"?{status:"ready"}:proof;
    }
    if(req.method!=="POST")throw missing();
    if(path.startsWith("/v1/connector/")){
      if(!bearer)throw denied();return connector.call(path.slice("/v1/connector/".length),body,bearer,registry.linkOrigin);
    }
    if(path==="/internal/v1/resolve"){
      if(!bearer||!matches(bearer,hash))throw denied();return registry.resolve(body);
    }
    if(!path.startsWith("/admin/v1/"))throw missing();
    const handled=await authenticateAdmin(req,path,body,bearer);
    if(handled!==undefined)return handled;
    const read=path==="/admin/v1/list"||path==="/admin/v1/detail";
    const actor=await admin.verify(bearer,!read);
    const b=object(body);
    if(path==="/admin/v1/list"){
      exact(b,Object.hasOwn(b,"filter")?["query","offset","filter"]:["query","offset"]);
      const result=await registry.list(b.query===""?"":string(b.query,80),integer(b.offset,0),Object.hasOwn(b,"filter")?string(b.filter,16):"ALL");
      return {...result,instances:result.instances.map(linked)};
    }
    if(path==="/admin/v1/detail"){exact(b,["instanceId"]);return linked(await registry.detail(instanceId(b.instanceId)));}
    if(path==="/admin/v1/create")return linked(await registry.create(b,actor));
    if(path==="/admin/v1/export")return operations.export(b,actor);
    if(path==="/admin/v1/onboarding"){exact(b,["instanceId"]);return operations.onboarding(instanceId(b.instanceId),actor);}
    if(path==="/admin/v1/pair"){exact(b,["instanceId"]);return registry.pairing(instanceId(b.instanceId),actor);}
    if(path==="/admin/v1/attest-initial-owner"){
      exact(b,["instanceId","ownerId","email","active","verificationRef"]);
      return registry.attestInitialOwner(instanceId(b.instanceId),{ownerId:b.ownerId,email:b.email,active:b.active,verificationRef:b.verificationRef},actor);
    }
    if(path==="/admin/v1/command"){exact(b,["instanceId","command"]);return registry.enqueue(instanceId(b.instanceId),b.command,actor);}
    if(path==="/admin/v1/route"){exact(b,["instanceId","action","expectedRevision","expectedCode","expectedState"]);return registry.route(instanceId(b.instanceId),{action:b.action,expectedRevision:b.expectedRevision,expectedCode:b.expectedCode,expectedState:b.expectedState},actor);}
    throw missing();
  });
}
