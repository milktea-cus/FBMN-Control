import {server,limitedJson} from "./http";
import {Fault,object,exact,instanceId,integer,string,secret,missing,invalid,checkedOrigin,publicLogo} from "./validation";

export function resolverService(controlOrigin:string,resolverSecret:string,transport:typeof fetch=fetch){
  checkedOrigin(controlOrigin);secret(resolverSecret);
  return server(async(req,path,body,bearer)=>{
    if(req.method==="GET"&&path==="/health")return {ok:true};
    if(req.method!=="POST"||path!=="/api/v1/resolve"||bearer!==undefined)throw missing();
    const b=object(body);exact(b,["code","protocolVersion"]);
    if(b.protocolVersion!==1||typeof b.code!=="string"||!/^[A-Z0-9][A-Z0-9_-]{2,47}$/.test(b.code))throw invalid();
    let response:Response;
    try{response=await transport(controlOrigin+"/internal/v1/resolve",{
      method:"POST",headers:{Authorization:"Bearer "+resolverSecret,"Content-Type":"application/json",Accept:"application/json"},
      body:JSON.stringify(b),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(5000)});}
    catch{throw new Fault(503,"resolver_unavailable");}
    if(response.status===404){await response.body?.cancel();throw missing();}
    if(!response.ok){await response.body?.cancel();throw new Fault(503,"resolver_unavailable");}
    try{
    const data=object(await limitedJson(response));exact(data,["route"]);
    const r=object(data.route);
    const fields=["status","instanceId","code","name","apiOrigin","authOrigin","authIssuer","imageOrigin","revision","expiresAt","protocolVersion","apiVersion"];
    exact(r,Object.hasOwn(r,"logoKey")?[...fields,"logoKey"]:fields);
    if(r.status!=="active"||r.code!==b.code||r.protocolVersion!==1||r.apiVersion!==1)throw new Fault(503,"resolver_unavailable");
    instanceId(r.instanceId);integer(r.revision);string(r.name,80);checkedOrigin(r.apiOrigin);checkedOrigin(r.authOrigin);checkedOrigin(r.imageOrigin);
    const issuer=string(r.authIssuer,300),expires=Date.parse(string(r.expiresAt,40));
    if(!/^https:\/\/[a-z0-9.-]+(?:\/[A-Za-z0-9_-]+)*$/.test(issuer)||new URL(issuer).origin!==r.authOrigin||
      !Number.isFinite(expires)||expires<=Date.now()||expires>Date.now()+3600000)throw new Fault(503,"resolver_unavailable");
    if(Object.hasOwn(r,"logoKey")&&publicLogo(r.logoKey)===null)throw invalid();
    return {route:r};
    }catch{throw new Fault(503,"resolver_unavailable");}
  },60);
}
