import {server,limitedJson} from "./http";
import type {ResolverDirectory} from "./resolver-directory";
import {Fault,object,exact,instanceId,integer,string,secret,missing,invalid,checkedOrigin,publicLogo} from "./validation";

const playPackage="vn.fbmn.order";
const playLink="https://play.google.com/store/apps/details?id="+playPackage;
export function invitationPage(path:string,playSigner?:string){
  if(path==="/.well-known/assetlinks.json"){
    // Only the actual Play app signing certificate is accepted here. The
    // upload key, debug key and NPP Admin/Control keys are not substitutes.
    if(!playSigner)return undefined;
    return {contentType:"application/json; charset=utf-8",body:JSON.stringify([{
      relation:["delegate_permission/common.handle_all_urls"],target:{namespace:"android_app",package_name:playPackage,
        sha256_cert_fingerprints:[playSigner.match(/../g)!.join(":").toUpperCase()]}
    }])};
  }
  const match=/^\/npp\/([A-Z0-9][A-Z0-9_-]{2,47})$/.exec(path);
  if(!match)return undefined;
  // Code grammar is ASCII only; never reflect arbitrary URL/query content.
  // This page does not assert that the code is active. The app must resolve
  // and confirm its NPP through the authenticated upstream lookup.
  return {contentType:"text/html; charset=utf-8",body:'<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FBMN Order</title><style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:1.25rem;color:#281d42;background:#faf8ff}h1{color:#6136a1}code{display:block;font-size:1.35rem;overflow-wrap:anywhere;padding:1rem;background:white;border:1px solid #ded6ee;border-radius:.7rem}a{display:inline-block;margin-top:1rem;color:#6136a1;font-weight:bold}</style><h1>FBMN Order</h1><p>Mã mời nhà phân phối:</p><code>'+match[1]+'</code><p>Mở ứng dụng FBMN Order và nhập mã này. Ứng dụng sẽ xác minh nhà phân phối trước khi đăng nhập.</p><a href="'+playLink+'" rel="noreferrer">FBMN Order trên Google Play</a><p>Liên kết Google Play chỉ sử dụng được khi ứng dụng đã phát hành.</p></html>'};
}
export function resolverService(controlOrigin:string,resolverSecret:string,transport:typeof fetch=fetch,playSigner?:string,directory?:Pick<ResolverDirectory,"resolve">){
  checkedOrigin(controlOrigin);secret(resolverSecret);
  if(playSigner!==undefined&&!/^[a-f0-9]{64}$/.test(playSigner))throw invalid();
  return server(async(req,path,body,bearer)=>{
    if(req.method==="GET"&&path==="/health")return {ok:true,...(directory?{directory:"independent"}:{})};
    if(req.method!=="POST"||path!=="/api/v1/resolve"||bearer!==undefined)throw missing();
    const b=object(body);exact(b,["code","protocolVersion"]);
    if(b.protocolVersion!==1||typeof b.code!=="string"||!/^[A-Z0-9][A-Z0-9_-]{2,47}$/.test(b.code))throw invalid();
    if(directory){
      // Bound client-visible latency; never fall back to the Control API.
      let timer:ReturnType<typeof setTimeout>|undefined;
      try{return await Promise.race([directory.resolve(b),new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(new Fault(503,"resolver_unavailable")),5000);
      })]);}
      catch(error){if(error instanceof Fault&&error.status===404)throw error;throw new Fault(503,"resolver_unavailable");}
      finally{if(timer!==undefined)clearTimeout(timer);}
    }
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
  },60,path=>invitationPage(path,playSigner));
}
