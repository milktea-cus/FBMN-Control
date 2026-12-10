import {test} from 'node:test';
import assert from 'node:assert/strict';
import {context} from './prisma-inventory.mjs';
test('an inspection comment needs the exact SHA and canonical human sender',()=>{
  const env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',
    GITHUB_REPOSITORY_OWNER_ID:'301684921',GITHUB_ACTOR_ID:'301684921',GITHUB_EVENT_NAME:'issue_comment',
    GITHUB_REF:'refs/heads/main',GITHUB_SHA:'a'.repeat(40)};
  const user={id:301684921,type:'User'};
  const event={action:'created',sender:user,comment:{body:'/inspect fbmn providers '+env.GITHUB_SHA,user},
    repository:{id:1489891113,full_name:env.GITHUB_REPOSITORY,default_branch:'main'}};
  context(env,event);
  assert.throws(()=>context(env,{...event,action:'edited'}),/untrusted_context/);
  assert.throws(()=>context(env,{...event,comment:{...event.comment,body:'/inspect fbmn providers old'}}),/untrusted_context/);
  assert.throws(()=>context(env,{...event,sender:{id:301684921,type:'Bot'}}),/untrusted_context/);
});
