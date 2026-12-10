import {test} from 'node:test';
import assert from 'node:assert/strict';
import {commands,context,credential,publicRows,rows,targets,workspace} from './prisma-inventory.mjs';
const env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',
  GITHUB_REPOSITORY_OWNER_ID:'301684921',GITHUB_ACTOR_ID:'301684921',GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_REF:'refs/heads/main',GITHUB_SHA:'a'.repeat(40),
  ACTIONS_ID_TOKEN_REQUEST_URL:'https://fixture.actions.githubusercontent.com/token?api-version=1',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN:'github-fixture'};
test('only owner dispatch on canonical main can request a provider token',()=>{
  context(env);
  for(const [key,value] of Object.entries({GITHUB_REPOSITORY:'clone/control',GITHUB_REPOSITORY_ID:'42',
    GITHUB_REPOSITORY_OWNER_ID:'43',GITHUB_ACTOR_ID:'44',GITHUB_EVENT_NAME:'pull_request',
    GITHUB_REF:'refs/heads/test',GITHUB_HEAD_REF:'evil',GITHUB_SHA:'bad',PRISMA_SERVICE_TOKEN:'old-secret'})) {
    assert.throws(()=>context({...env,[key]:value}),/untrusted_context/);
  }
});
test('project selection never includes another project or trusts a renamed Control',()=>{
  const list={ok:true,data:{projects:[{id:'o'.repeat(24),name:'fbmn-order'},
    {id:'efbzvt9xba8c7om7od49smet',name:'fbmn-control'},{id:'t'.repeat(24),name:'other'}]}};
  assert.equal(targets(list).length,2);
  assert.throws(()=>targets({ok:true,data:{projects:[...list.data.projects,list.data.projects[0]]}}));
  assert.throws(()=>targets({ok:true,data:{projects:[list.data.projects[0],{id:'x'.repeat(24),name:'fbmn-control'}]}}));
  assert.throws(()=>rows({ok:false,error:{summary:'secret'}},'projects'));
});
test('only public metadata is retained; variable values and unsafe URLs never escape',()=>{
  const canary='DO_NOT_PRINT_PRIVATE_KEY';
  const vars=publicRows({ok:true,data:{variables:[{name:'TURSO_AUTH_TOKEN',value:canary,encryptedValue:canary,role:'production'}]}},'variables');
  assert.deepEqual(vars,[{name:'TURSO_AUTH_TOKEN'}]);
  const services=publicRows({ok:true,data:{services:[{id:'api-a',name:'api',url:'https://api.example.com',secret:canary},
    {id:'api-b',url:'https://user:password@api.example.com'},
    {id:'api-c',url:'https://api.example.com/?token='+canary}]}},'services');
  assert.equal(services[0].origin,'https://api.example.com');
  assert.equal(services[1].origin,undefined);assert.equal(services[2].origin,undefined);
  assert.ok(!JSON.stringify([vars,services]).includes(canary));
});
test('commands contain only list operations and explicit project/role selectors',()=>{
  for(const args of Object.values(commands('a'.repeat(24)))){
    assert.ok(args.includes('list'));assert.ok(args.includes('--project'));assert.ok(args.includes('--json'));
    assert.ok(!args.some(x=>['deploy','create','add','delete','set','update'].includes(x)));
  }
  assert.throws(()=>commands('x;echo secret'));
});
test('OIDC exchange is pinned and a different workspace fails without exposing its token',async()=>{
  const calls=[];
  const request=async(url,init)=>{calls.push({url,init});return Response.json(calls.length===1?{value:'jwt.fixture.signature'}:{data:{workspaceId:workspace,value:'x'.repeat(40)}});};
  assert.equal(await credential(env,request),'x'.repeat(40));
  assert.equal(new URL(calls[0].url).searchParams.get('audience'),'prisma-cloud');
  assert.equal(calls[1].url,'https://api.prisma.io/v1/auth/github-actions/token');
  assert.equal(calls[1].init.redirect,'error');
  let n=0;
  await assert.rejects(credential(env,async()=>Response.json(++n===1?{value:'jwt.fixture.signature'}:{data:{workspaceId:'wrong',value:'private-value'}})),/workspace_or_credential_mismatch/);
  await assert.rejects(credential({...env,ACTIONS_ID_TOKEN_REQUEST_URL:'https://evil.example.com/token'},request),/oidc_unavailable/);
});
