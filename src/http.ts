import {createServer,type IncomingMessage} from "node:http";
import {Fault,invalid,denied} from "./validation";
export type Handler=(req:IncomingMessage,path:string,body:unknown,bearer:string|undefined)=>Promise<unknown>;
export async function limitedJson(response:Response,limit=65536):Promise<unknown>{
  if(!response.body||response.headers.get("content-type")?.split(";")[0]?.trim()!=="application/json"){
    await response.body?.cancel();throw new Fault(503,"upstream_unavailable");
  }
  const reader=response.body.getReader();let size=0;const chunks:Buffer[]=[];
  try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.byteLength;
    if(size>limit){await reader.cancel();throw new Fault(503,"upstream_unavailable");}
    chunks.push(Buffer.from(r.value));}
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }finally{reader.releaseLock();}
}
async function input(req:IncomingMessage):Promise<unknown>{
  if(req.method==="GET")return {};
  if(req.headers["content-type"]?.split(";")[0]?.trim()!=="application/json")throw invalid();
  const parts:Buffer[]=[];let bytes=0;
  for await(const chunk of req.iterator({destroyOnReturn:false})){
    const b=Buffer.from(chunk);bytes+=b.length;
    if(bytes>65536)throw new Fault(413,"body_too_large");parts.push(b);
  }
  try{return JSON.parse(Buffer.concat(parts).toString("utf8"));}catch{throw invalid();}
}
function auth(req:IncomingMessage):string|undefined{
  const h=req.headers.authorization;if(h===undefined)return undefined;
  if(!h.startsWith("Bearer ")||h.length>2055||!/^[A-Za-z0-9._~%+=/-]+$/.test(h.slice(7)))throw denied();
  return h.slice(7);
}
export class Limiter {
  private readonly buckets=new Map<string,{until:number,count:number}>();
  check(key:string,limit:number,now=Date.now()){
    let b=this.buckets.get(key);
    if(!b||b.until<=now){
      if(this.buckets.size>=4096){for(const [k,v] of this.buckets)if(v.until<=now)this.buckets.delete(k);}
      if(this.buckets.size>=4096&&!this.buckets.has(key))throw new Fault(429,"rate_limited");
      b={until:now+60000,count:0};this.buckets.set(key,b);
    }
    if(++b.count>limit)throw new Fault(429,"rate_limited");
  }
}
type PublicGet={contentType:string;body:string};
export function server(handler:Handler,limit=240,publicGet?:(path:string)=>PublicGet|undefined){
  const limiter=new Limiter();
  // Separate bounded maps as well as quotas: a public GET flood must not
  // consume native lookup slots or exhaust their address bucket capacity.
  const publicLimiter=new Limiter();
  const result=createServer(async(req,res)=>{
    const send=(status:number,value:unknown)=>{
      if(res.destroyed||res.writableEnded)return;
      res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...(status===413?{Connection:"close"}:{}),
        "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});
      res.end(JSON.stringify(value));
    };
    try{
      // Resolver invitation/association documents are the only browser GET
      // exception. No browser request can reach the native JSON handler.
      const page=req.method==="GET"?publicGet?.(req.url??""):undefined;
      if(page){
        publicLimiter.check(req.socket.remoteAddress??"unknown",limit);
        res.writeHead(200,{"Content-Type":page.contentType,"Cache-Control":"no-store",
          "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer",
          "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"});
        res.end(page.body);return;
      }
      if(req.headers.origin!==undefined||req.headers["sec-fetch-site"]!==undefined)throw new Fault(403,"forbidden");
      if(req.method!=="POST"&&req.method!=="GET")throw new Fault(405,"method_not_allowed");
      const path=req.url??"";
      if(!/^\/[A-Za-z0-9_/-]{1,150}$/.test(path))throw invalid();
      limiter.check(req.socket.remoteAddress??"unknown",limit);
      send(200,await handler(req,path,await input(req),auth(req)));
    }catch(e){
      const f=e instanceof Fault?e:new Fault(503,"unavailable");
      send(f.status,{error:f.code});
    }
  });
  result.requestTimeout=15000;result.headersTimeout=5000;result.maxHeadersCount=40;
  return result;
}
