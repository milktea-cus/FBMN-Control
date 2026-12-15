import type {Client} from "@libsql/client" with {"resolution-mode":"import"};
import {code,instanceId,integer,string,object,exact,checkedOrigin,publicLogo,identifier,digest,conflict,invalid,missing,Fault} from "./validation";

// This database contains only the public route projection and opaque Owner
// bindings. It is neither the Control registry nor any NPP/Relay database.
export const directorySchema=[
  "CREATE TABLE resolver_routes (instance_id TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483647), fenced INTEGER NOT NULL CHECK(fenced IN (0,1)), route_revision INTEGER NOT NULL CHECK(route_revision BETWEEN 0 AND 2147483647), route_code TEXT UNIQUE, route_state TEXT NOT NULL CHECK(route_state IN ('PENDING','ACTIVE','REVOKED')), route_json TEXT, owner_key TEXT, CHECK((route_revision=0 AND route_code IS NULL AND route_state='PENDING') OR (route_revision>0 AND route_code IS NOT NULL)), CHECK((route_json IS NULL AND owner_key IS NULL) OR (route_json IS NOT NULL AND owner_key IS NOT NULL AND route_state='ACTIVE')))",
  "CREATE TABLE resolver_retired_codes (code TEXT PRIMARY KEY NOT NULL, instance_id TEXT NOT NULL, route_revision INTEGER NOT NULL CHECK(route_revision BETWEEN 1 AND 2147483647))"
] as const;
export async function verifyDirectory(db:Client){
  const rows=(await db.execute("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name")).rows;
  const expected=[...directorySchema].reverse();
  if(rows.length!==expected.length||rows.some((r,i)=>r.type!=="table"||r.sql!==expected[i]))throw Error("resolver_schema_refused");
  await db.execute("SELECT instance_id,version FROM resolver_routes LIMIT 1");
}
export type PublicRoute={status:"active";instanceId:string;code:string;name:string;apiOrigin:string;authOrigin:string;
  authIssuer:string;imageOrigin:string;revision:number;protocolVersion:1;apiVersion:1;logoKey?:string};
export type DirectorySnapshot={instanceId:string;revision:number;code:string|null;state:"PENDING"|"ACTIVE"|"REVOKED";
  route:PublicRoute|null;ownerKey:string|null};
type Stored={version:number;fenced:boolean;snapshot:DirectorySnapshot};
export const ownerBinding=(id:string,ownerId:string)=>digest(JSON.stringify([instanceId(id),identifier(ownerId)]));
function normalize(s:DirectorySnapshot):DirectorySnapshot{
  const id=instanceId(s.instanceId),revision=integer(s.revision,0),c=s.code===null?null:code(s.code);
  if(!["PENDING","ACTIVE","REVOKED"].includes(s.state)||(revision===0)!==(c===null)||revision===0&&s.state!=="PENDING")throw invalid();
  let route:PublicRoute|null=null,ownerKey:string|null=null;
  if(s.route!==null){
    if(s.state!=="ACTIVE"||typeof s.ownerKey!=="string"||!/^[a-f0-9]{64}$/.test(s.ownerKey))throw invalid();
    const r=object(s.route),fields=["status","instanceId","code","name","apiOrigin","authOrigin","authIssuer","imageOrigin","revision","protocolVersion","apiVersion"];
    exact(r,Object.hasOwn(r,"logoKey")?[...fields,"logoKey"]:fields);
    if(r.status!=="active"||r.instanceId!==id||r.code!==c||r.revision!==revision||r.protocolVersion!==1||r.apiVersion!==1)throw invalid();
    const issuer=string(r.authIssuer,300),authOrigin=checkedOrigin(r.authOrigin);
    if(!/^https:\/\/[a-z0-9.-]+(?:\/[A-Za-z0-9_-]+)*$/.test(issuer)||new URL(issuer).origin!==authOrigin)throw invalid();
    route={status:"active",instanceId:id,code:code(c),name:string(r.name,80),apiOrigin:checkedOrigin(r.apiOrigin),
      authOrigin,authIssuer:issuer,imageOrigin:checkedOrigin(r.imageOrigin),revision,protocolVersion:1,apiVersion:1};
    if(Object.hasOwn(r,"logoKey")){const logo=publicLogo(r.logoKey);if(!logo)throw invalid();route.logoKey=logo;}
    ownerKey=s.ownerKey;
  }else if(s.ownerKey!==null)throw invalid();
  return {instanceId:id,revision,code:c,state:s.state,route,ownerKey};
}
function decode(raw:unknown):Stored|null{
  if(raw===undefined)return null;
  const r=raw as Record<string,unknown>;
  if(r.fenced!==0&&r.fenced!==1||r.route_json!==null&&typeof r.route_json!=="string")throw invalid();
  const snapshot=normalize({instanceId:r.instance_id as string,revision:r.route_revision as number,code:r.route_code as string|null,
    state:r.route_state as DirectorySnapshot["state"],route:r.route_json===null?null:JSON.parse(r.route_json),ownerKey:r.owner_key as string|null});
  return {version:integer(r.version),fenced:r.fenced===1,snapshot};
}
const select="SELECT instance_id,version,fenced,route_revision,route_code,route_state,route_json,owner_key FROM resolver_routes";
// History conflicts cannot be repaired by retrying the same Registry snapshot.
export class RouteHistoryConflict extends Fault{constructor(){super(409,"state_conflict");}}
export class ResolverDirectory{
  private verified:Promise<void>|undefined;
  constructor(readonly db:Client){}
  // Keep a failed verification retryable, without starting overlapping schema checks.
  ready(){
    if(!this.verified)this.verified=verifyDirectory(this.db).catch(error=>{this.verified=undefined;throw error;});
    return this.verified;
  }
  async get(id:string){
    await this.ready();
    return decode((await this.db.execute({sql:select+" WHERE instance_id=?",args:[instanceId(id)]})).rows[0]);
  }
  // Before a restrictive or permissive registry mutation commits, mark its
  // old projection unavailable. A lost response or abandoned transaction
  // can only cause temporary denial, never restore an obsolete route.
  async fence(id:string){
    await this.ready();
    await this.db.execute({sql:"INSERT INTO resolver_routes(instance_id,version,fenced,route_revision,route_state) VALUES(?,1,1,0,'PENDING') ON CONFLICT(instance_id) DO UPDATE SET version=version+1,fenced=1",args:[instanceId(id)]});
  }
  // Explicit revoke/rotate is irreversible in the directory, even if the
  // Registry commit is uncertain. Record the retirement and fence atomically.
  // A failed Registry mutation may require a fresh code; never revive this one.
  async retireAndFence(id:string,retired:{code:string;revision:number},expectedVersion:number){
    id=instanceId(id);const c=code(retired.code),revision=integer(retired.revision);integer(expectedVersion,0);
    await this.ready();
    const tx=await this.db.transaction("write");
    try{
      const old=decode((await tx.execute({sql:select+" WHERE instance_id=?",args:[id]})).rows[0]);
      const retire=async(value:string,rev:number)=>{
        const claimed=(await tx.execute({sql:"SELECT instance_id FROM resolver_routes WHERE route_code=?",args:[value]})).rows[0];
        if(claimed&&claimed.instance_id!==id)throw new RouteHistoryConflict();
        await tx.execute({sql:"INSERT INTO resolver_retired_codes(code,instance_id,route_revision) VALUES(?,?,?) ON CONFLICT(code) DO NOTHING",args:[value,id,rev]});
        const row=(await tx.execute({sql:"SELECT instance_id,route_revision FROM resolver_retired_codes WHERE code=?",args:[value]})).rows[0];
        if(!row||row.instance_id!==id||row.route_revision!==rev)throw new RouteHistoryConflict();
      };
      await retire(c,revision);
      const matches=(old?.version??0)===expectedVersion;
      // A delayed directory transaction may outlive the Registry lock.
      // Retire another code only if it is still the observed version.
      // The explicitly requested code is always retired, even on conflict.
      if(matches&&old?.snapshot.code&&old.snapshot.code!==c)await retire(old.snapshot.code,old.snapshot.revision);
      if(matches||old?.snapshot.code===c)
        await tx.execute({sql:"INSERT INTO resolver_routes(instance_id,version,fenced,route_revision,route_state) VALUES(?,1,1,0,'PENDING') ON CONFLICT(instance_id) DO UPDATE SET version=version+1,fenced=1",args:[id]});
      await tx.commit();
      if(!matches)throw conflict();
    }finally{tx.close();}
  }
  async publish(raw:DirectorySnapshot,expectedVersion:number){
    const s=normalize(raw);integer(expectedVersion,0);
    await this.ready();
    const tx=await this.db.transaction("write");
    try{
      const old=decode((await tx.execute({sql:select+" WHERE instance_id=?",args:[s.instanceId]})).rows[0]);
      if((old?.version??0)!==expectedVersion)throw conflict();
      if(old){
        const p=old.snapshot;
        if(s.revision<p.revision||s.revision===p.revision&&(s.code!==p.code||
          p.state==="REVOKED"&&s.state!=="REVOKED"||p.state==="ACTIVE"&&s.state==="PENDING")||
          s.revision>p.revision&&s.code===p.code)throw new RouteHistoryConflict();
        if(!old.fenced&&JSON.stringify(p)===JSON.stringify(s)){await tx.commit();return old.version;}
      }
      // Persist tombstones even when the current code rotates. Neither an old
      // snapshot nor a different tenant can reintroduce a retired code.
      if(s.code){
        const retired=(await tx.execute({sql:"SELECT instance_id,route_revision FROM resolver_retired_codes WHERE code=?",args:[s.code]})).rows[0];
        if(retired&&(retired.instance_id!==s.instanceId||retired.route_revision!==s.revision||s.state!=="REVOKED"))throw new RouteHistoryConflict();
      }
      const retire=async(c:string,revision:number)=>{
        await tx.execute({sql:"INSERT INTO resolver_retired_codes(code,instance_id,route_revision) VALUES(?,?,?) ON CONFLICT(code) DO NOTHING",args:[c,s.instanceId,revision]});
        const r=(await tx.execute({sql:"SELECT instance_id,route_revision FROM resolver_retired_codes WHERE code=?",args:[c]})).rows[0];
        if(!r||r.instance_id!==s.instanceId||r.route_revision!==revision)throw conflict();
      };
      if(old?.snapshot.code&&old.snapshot.code!==s.code)await retire(old.snapshot.code,old.snapshot.revision);
      if(s.code&&s.state==="REVOKED")await retire(s.code,s.revision);
      if(s.code){
        const existing=(await tx.execute({sql:"SELECT instance_id FROM resolver_routes WHERE route_code=?",args:[s.code]})).rows[0];
        if(existing&&existing.instance_id!==s.instanceId)throw new RouteHistoryConflict();
      }
      const next=integer(expectedVersion+1),payload=s.route?JSON.stringify(s.route):null;
      const args=[next,s.revision,s.code,s.state,payload,s.ownerKey,s.instanceId];
      const result=old?await tx.execute({sql:"UPDATE resolver_routes SET version=?,fenced=0,route_revision=?,route_code=?,route_state=?,route_json=?,owner_key=? WHERE instance_id=? AND version=?",args:[...args,expectedVersion]}):
        await tx.execute({sql:"INSERT INTO resolver_routes(version,fenced,route_revision,route_code,route_state,route_json,owner_key,instance_id) VALUES(?,0,?,?,?,?,?,?)",args});
      if(result.rowsAffected!==1)throw conflict();
      await tx.commit();return next;
    }finally{tx.close();}
  }
  async resolve(raw:unknown){
    const b=object(raw);exact(b,["code","protocolVersion"]);if(b.protocolVersion!==1)throw invalid();
    const c=code(b.code);await this.ready();
    const row=decode((await this.db.execute({sql:select+" WHERE route_code=?",args:[c]})).rows[0]);
    if(!row||row.fenced||!row.snapshot.route)throw missing();
    return {route:{...row.snapshot.route,expiresAt:new Date(Date.now()+3600000).toISOString()}};
  }
  async invitation(id:string,ownerId:string|null,linkOrigin:string){
    const row=await this.get(id);if(!row)return null;
    const r=row.snapshot.route;
    const allowed=!row.fenced&&r&&ownerId!==null&&row.snapshot.ownerKey===ownerBinding(id,ownerId);
    return {version:row.version,ownerId,invite:allowed&&r?{code:r.code,revision:r.revision,link:checkedOrigin(linkOrigin)+"/npp/"+r.code}:null};
  }
}
