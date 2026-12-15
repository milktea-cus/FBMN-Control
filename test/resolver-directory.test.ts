import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ResolverDirectory,directorySchema,verifyDirectory,ownerBinding,type DirectorySnapshot} from "../src/resolver-directory";
import {resolverService} from "../src/resolver";
import {Fault,newSecret} from "../src/validation";
function active(id:string,c:string,revision=1):DirectorySnapshot{
  return {instanceId:id,code:c,revision,state:"ACTIVE",ownerKey:ownerBinding(id,"owner-a"),
    route:{status:"active",instanceId:id,code:c,name:"NPP "+id,apiOrigin:"https://api-"+id+".example.com",
      authOrigin:"https://auth-"+id+".example.com",authIssuer:"https://auth-"+id+".example.com/auth",imageOrigin:"https://img-"+id+".example.com",
      revision,apiVersion:1,protocolVersion:1}};
}
const status=(n:number)=>(e:unknown)=>e instanceof Fault&&e.status===n;
test("Persistent independent Resolver: two NPPs, restart, CAS, fence, pause/resume and permanent tombstones",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"fbmn-directory-")),url="file:"+join(dir,"directory.db");
  const {createClient}=await import("@libsql/client");
  let client=createClient({url});
  let server:ReturnType<typeof resolverService>|undefined;
  try{
    for(const ddl of directorySchema)await client.execute(ddl);
    await verifyDirectory(client);
    let d=new ResolverDirectory(client);
    const a=active("npp-a","AAA"),b=active("npp-b","BBB");
    assert.equal(await d.publish(a,0),1);assert.equal(await d.publish(b,0),1);
    client.close();client=createClient({url});d=new ResolverDirectory(client);await verifyDirectory(client);
    let upstreamCalls=0;
    server=resolverService("https://control.example.com",newSecret(),async()=>{upstreamCalls++;throw Error("Control offline");},undefined,d);
    await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
    const addr=server.address();assert.ok(addr&&typeof addr!=="string");
    const post=(c:string)=>fetch("http://127.0.0.1:"+addr.port+"/api/v1/resolve",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code:c,protocolVersion:1})});
    const first=await post("AAA");assert.equal(first.status,200);assert.equal((await first.json()).route.instanceId,"npp-a");
    assert.equal(upstreamCalls,0);
    assert.deepEqual(await d.invitation("npp-a","wrong-owner","https://links.example.com"),{version:1,ownerId:"wrong-owner",invite:null});
    await d.fence("npp-a");
    assert.equal((await post("AAA")).status,404);assert.equal((await post("BBB")).status,200);
    await assert.rejects(d.publish(a,1),status(409));
    const paused={...a,route:null,ownerKey:null};
    assert.equal(await d.publish(paused,2),3);
    assert.equal((await post("AAA")).status,404);
    assert.equal(await d.publish(a,3),4);
    assert.equal((await post("AAA")).status,200);
    // Simulate a crash after the irreversible fence but before Registry publication,
    // then restoring an ACTIVE Registry snapshot. The code must stay retired.
    await d.retireAndFence("npp-a",{code:"AAA",revision:1},4);
    assert.equal((await post("AAA")).status,404);
    await assert.rejects(d.publish(a,5),status(409));
    const revoked:DirectorySnapshot={...paused,state:"REVOKED"};
    assert.equal(await d.publish(revoked,5),6);
    await assert.rejects(d.publish(a,6),status(409));
    const next=active("npp-a","CCC",2);assert.equal(await d.publish(next,6),7);
    assert.equal((await post("CCC")).status,200);assert.equal((await post("AAA")).status,404);
    // A late REVOKE for AAA cannot retire the new CCC route after its publication.
    await assert.rejects(d.retireAndFence("npp-a",{code:"AAA",revision:1},4),status(409));
    assert.equal((await post("CCC")).status,200);
    assert.equal((await d.get("npp-a"))?.version,7);
    await assert.rejects(d.publish(a,7),status(409));
    await assert.rejects(d.publish(active("npp-c","AAA"),0),status(409));
    assert.equal(upstreamCalls,0);
  }finally{
    if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));
    client.close();rmSync(dir,{recursive:true,force:true});
  }
});

test("Independent Resolver bounds a stalled lookup without calling Control",async()=>{
 let calls=0;
 const server=resolverService("https://control.example.com",newSecret(),async()=>{calls++;throw Error("offline");},undefined,{resolve:async()=>new Promise<never>(()=>{})});
 await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
 try{
  const addr=server.address();assert.ok(addr&&typeof addr!=="string");
  const response=await fetch("http://127.0.0.1:"+addr.port+"/api/v1/resolve",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code:"ABC",protocolVersion:1}),signal:AbortSignal.timeout(8000)});
  assert.equal(response.status,503);assert.equal(calls,0);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
