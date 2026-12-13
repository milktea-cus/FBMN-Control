import test from "node:test";
import assert from "node:assert/strict";
import {authorize,ORDER_SHA,PAYLOAD_SHA} from "./order-catalog-import.mjs";
const sha="a".repeat(40),actor={id:301684921,login:"milktea-cus",type:"User"};
const env={GITHUB_SHA:sha,GITHUB_REPOSITORY:"milktea-cus/FBMN-Control",GITHUB_REPOSITORY_ID:"1489891113",GITHUB_REPOSITORY_OWNER_ID:"301684921",GITHUB_ACTOR_ID:"301684921",GITHUB_ACTOR:"milktea-cus",GITHUB_REF:"refs/heads/main",GITHUB_RUN_ATTEMPT:"1",GITHUB_EVENT_NAME:"issue_comment",GITHUB_RUN_ID:"123"};
const event={action:"created",repository:{id:1489891113,full_name:env.GITHUB_REPOSITORY,default_branch:"main",owner:actor},issue:{number:1,state:"closed",pull_request:{url:"https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1"}},sender:actor,comment:{user:actor,body:"/catalog fbmn order "+sha+" "+ORDER_SHA+" "+PAYLOAD_SHA}};
test("exact approved Control command only",()=>{
 assert.doesNotThrow(()=>authorize(env,event));
 for(const e of [{...env,GITHUB_REF:"refs/heads/dev"},{...env,GITHUB_ACTOR_ID:"1"},{...env,GITHUB_RUN_ATTEMPT:"2"},{...env,GITHUB_REPOSITORY_ID:"1487165614"}])assert.throws(()=>authorize(e,event));
 for(const e of [{...event,comment:{...event.comment,body:event.comment.body.replace(PAYLOAD_SHA,"0".repeat(64))}},{...event,comment:{...event.comment,body:event.comment.body.replace(ORDER_SHA,"0".repeat(40))}},{...event,issue:{...event.issue,number:2}},{...event,sender:{...actor,id:1}}])assert.throws(()=>authorize(env,e));
});
