import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {selectProject,selectDb,roleVariables,authorizeContext} from './platform-provision.mjs';
const ws={id:'wksp_www1zvqhcflbnjgrtfvr7yrz'};
const project=(name,id)=>({name,id,defaultRegion:'ap-southeast-1',workspace:ws,logicalId:name});
test('existing exact role is reused; only missing roles can be created',()=>{
 const order=project('fbmn-order','proj_ljz0slruw02mndemnp92loz2'),resolver=project('fbmn-resolver','proj_aaaaaaaaaaaaaaaaaaaa');
 assert.equal(selectProject([order,resolver],'fbmn-order'),order);
 assert.equal(selectProject([order,resolver],'fbmn-resolver',true),resolver);
 assert.equal(selectProject([order,resolver],'fbmn-relay',true),null);
 assert.throws(()=>selectProject([order],'fbmn-control',true),/existing_project_missing/);
 assert.throws(()=>selectProject([resolver,{...resolver,id:'proj_bbbbbbbbbbbbbbbbbbbb',name:'FBMN-Resolver'}],'fbmn-resolver',true),/project_ambiguous/);
 assert.throws(()=>selectProject([{...resolver,id:order.id}],'fbmn-resolver'),/project_alias/);
});
test('separate Singapore Relay database; deny inherited or renamed database',()=>{
 const d={Name:'fbmn-relay',DbId:'12345678-1234-1234-1234-123456789abc',Hostname:'fbmn-relay-milktea.aws-ap-southeast-1.turso.io',primaryRegion:'aws-ap-southeast-1',group:'default'};
 assert.equal(selectDb([d],'fbmn-relay',true),d);
 assert.equal(selectDb([],'fbmn-relay',true),null);
 assert.throws(()=>selectDb([{...d,parent:{id:'old'}}],'fbmn-relay'),/relay_database_not_independent/);
 assert.throws(()=>selectDb([{...d,Hostname:'fbmn-control-milktea.aws-ap-southeast-1.turso.io'}],'fbmn-relay'),/database_identity_mismatch/);
});
test('role variables cannot import registry or unrelated credentials',()=>{
 assert.deepEqual([...roleVariables([{name:'FBMN_RESOLVER_LOOKUP_KEY'}],['FBMN_RESOLVER_LOOKUP_KEY'])],['FBMN_RESOLVER_LOOKUP_KEY']);
 assert.throws(()=>roleVariables([{name:'DATABASE_URL'}],['FBMN_RESOLVER_LOOKUP_KEY']),/role_variables_conflict/);
});
test('actual closed Control PR #1 comment authorizes only exact owner/current-main commands',()=>{
 const sha='a'.repeat(40),user={id:301684921,type:'User'};
 const env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',GITHUB_REPOSITORY_OWNER_ID:'301684921',GITHUB_ACTOR_ID:'301684921',GITHUB_REF:'refs/heads/main',GITHUB_SHA:sha,GITHUB_RUN_ATTEMPT:'1',GITHUB_EVENT_NAME:'issue_comment',FBMN_PRISMA_PROVISION_TOKEN:'x'.repeat(24),FBMN_TURSO_PLATFORM_TOKEN:'x'.repeat(24),FBMN_GITHUB_CONFIG_TOKEN:'x'.repeat(24),FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT:'{}'};
 const issue={number:1,state:'closed',pull_request:{url:'https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1'}};
 const event={action:'created',repository:{id:1489891113,full_name:env.GITHUB_REPOSITORY,default_branch:'main'},issue,sender:user,comment:{user,body:'/provision fbmn platform '+sha}};
 assert.doesNotThrow(()=>authorizeContext(env,event));
 for(const bad of [
  {...event,issue:{...issue,number:2}},
  {...event,issue:{number:1,state:'closed'}},
  {...event,issue:{...issue,state:'open'}},
  {...event,issue:{...issue,pull_request:{url:'https://api.github.com/repos/other/repo/pulls/1'}}},
  {...event,comment:{...event.comment,body:'/provision fbmn platform '+('b'.repeat(40))}},
  {...event,sender:{id:99,type:'User'}},
 ])assert.throws(()=>authorizeContext(env,bad),/untrusted_context/);
 for(const bad of [{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_REF:'refs/pull/1/merge'},{GITHUB_HEAD_REF:'fork'}])assert.throws(()=>authorizeContext({...env,...bad},event),/untrusted_context/);
 const workflow=readFileSync(new URL('../.github/workflows/platform-provision.yml',import.meta.url),'utf8');
 assert.ok(workflow.includes("github.event.issue.state == 'closed'"));
 assert.ok(workflow.includes("github.event.issue.pull_request.url == '"+issue.pull_request.url+"'"));
 assert.ok(!workflow.includes('github.event.issue.pull_request == null'));
 assert.ok(workflow.includes('ref: $'+'{{ github.sha }}'));
});
