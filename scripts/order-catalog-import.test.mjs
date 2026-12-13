import test from "node:test";
import assert from "node:assert/strict";
import {validateDbInput} from "./order-catalog-db.mjs";
import {authorize,ORDER_SHA,PAYLOAD_SHA,pollPayload,dbChildEnvironment,dbChildError,provider} from "./order-catalog-import.mjs";
const sha="a".repeat(40),actor={id:301684921,login:"milktea-cus",type:"User"};
const env={GITHUB_SHA:sha,GITHUB_REPOSITORY:"milktea-cus/FBMN-Control",GITHUB_REPOSITORY_ID:"1489891113",GITHUB_REPOSITORY_OWNER_ID:"301684921",GITHUB_ACTOR_ID:"301684921",GITHUB_ACTOR:"milktea-cus",GITHUB_REF:"refs/heads/main",GITHUB_RUN_ATTEMPT:"1",GITHUB_EVENT_NAME:"issue_comment",GITHUB_RUN_ID:"123"};
const event={action:"created",repository:{id:1489891113,full_name:env.GITHUB_REPOSITORY,default_branch:"main",owner:actor},issue:{number:1,state:"closed",pull_request:{url:"https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1"}},sender:actor,comment:{user:actor,body:"/catalog fbmn order "+sha+" "+ORDER_SHA+" "+PAYLOAD_SHA}};
test("exact approved Control command only",()=>{
 assert.doesNotThrow(()=>authorize(env,event));
 for(const e of [{...env,GITHUB_REF:"refs/heads/dev"},{...env,GITHUB_ACTOR_ID:"1"},{...env,GITHUB_RUN_ATTEMPT:"2"},{...env,GITHUB_REPOSITORY_ID:"1487165614"}])assert.throws(()=>authorize(e,event));
 for(const e of [{...event,comment:{...event.comment,body:event.comment.body.replace(PAYLOAD_SHA,"0".repeat(64))}},{...event,comment:{...event.comment,body:event.comment.body.replace(ORDER_SHA,"0".repeat(40))}},{...event,issue:{...event.issue,number:2}},{...event,sender:{...actor,id:1}}])assert.throws(()=>authorize(env,e));
});

test("payload polling retries timeout and honors a single bounded deadline",async()=>{
 let now=0,calls=0;
 const opts={clock:()=>now,sleep:async ms=>{now+=ms;},budget:12000,request:async()=>{calls++;if(calls===1)throw Error("timeout");return new Response("YWJj");}};
 assert.equal(await pollPayload("fixture",opts),"YWJj");assert.equal(calls,2);
 now=0;calls=0;
 await assert.rejects(pollPayload("fixture",{...opts,request:async()=>{calls++;return new Response("Forbidden",{status:403});}}),/payload_unavailable/);
 assert.equal(now,12000);assert.equal(calls,3);
});
test("DB child cannot inherit provider credentials or select another database",()=>{
 assert.deepEqual(dbChildEnvironment({PATH:"/bin",FBMN_TURSO_PLATFORM_TOKEN:"private",GH_TOKEN:"private",ACTIONS_ID_TOKEN_REQUEST_TOKEN:"private",NODE_OPTIONS:"private"}),{PATH:"/bin"});
 const i={workspace:"/tmp",mode:"inspect",token:"a.b.c",url:"libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io"};
 assert.doesNotThrow(()=>validateDbInput(i));
 assert.doesNotThrow(()=>validateDbInput({...i,url:"libsql://fbmn-order-cat-backup-123-milktea.aws-ap-southeast-1.turso.io"}));
 assert.throws(()=>validateDbInput({...i,mode:"publish",url:"libsql://fbmn-order-cat-backup-123-milktea.aws-ap-southeast-1.turso.io",expectedCatalogDigest:"a".repeat(64)}),/db_scope/);
 assert.throws(()=>validateDbInput({...i,url:"libsql://fbmn-control-milktea.aws-ap-southeast-1.turso.io"}),/db_scope/);
 assert.throws(()=>validateDbInput({...i,mode:"publish"}),/backup_unverified/);
});
test("provider never mints a writable token for a recovery copy or unrelated DB",async()=>{
 let calls=0;
 const p=await provider("fixture",async()=>{calls++;return new Response(JSON.stringify({jwt:"a.b.c"}));});
 await assert.rejects(p.jwt("fbmn-order-cat-backup-123",false),/provider_target_mismatch/);
 await assert.rejects(p.jwt("fbmn-control",true),/provider_target_mismatch/);
 assert.equal(calls,0);
 assert.equal(await p.jwt("fbmn-order",true),"a.b.c");
});

test("safe DB diagnostics survive SQLite experimental warning",()=>{
 assert.equal(dbChildError("(node:123) ExperimentalWarning: SQLite is an experimental feature\npostcommit_readback_failed\n"),"postcommit_readback_failed");
 assert.equal(dbChildError("catalog_changed_since_backup\n(node:123) ExperimentalWarning: SQLite\n"),"catalog_changed_since_backup");
 assert.equal(dbChildError("private details\n"),"db_operation_failed");
 assert.equal(dbChildError("npp_paused\npostcommit_readback_failed\n"),"db_operation_failed");
});
