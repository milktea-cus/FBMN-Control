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
  const list={ok:true,result:{items:[{id:'o'.repeat(24),name:'fbmn-order'},
    {id:'efbzvt9xba8c7om7od49smet',name:'fbmn-control'},{id:'t'.repeat(24),name:'other'}]}};
  assert.equal(targets(list).length,2);
  assert.throws(()=>targets({ok:true,result:{items:[...list.result.items,list.result.items[0]]}}));
  assert.throws(()=>targets({ok:true,result:{items:[list.result.items[0],{id:'x'.repeat(24),name:'fbmn-control'}]}}));
  assert.throws(()=>rows({ok:false,error:{summary:'secret'}},'projects'));
});
test('only public metadata is retained; variable values and unsafe URLs never escape',()=>{
  const canary='DO_NOT_PRINT_PRIVATE_KEY';
  const vars=publicRows({ok:true,result:{variables:[{name:'TURSO_AUTH_TOKEN',value:canary,encryptedValue:canary,role:'production'}]}},'variables');
  assert.deepEqual(vars,[{name:'TURSO_AUTH_TOKEN'}]);
  const services=publicRows({ok:true,result:{services:[{id:'api-a',name:'api',url:'https://api.example.com',secret:canary},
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
  await assert.rejects(credential(env,async()=>Response.json(++n===1?{value:'jwt.fixture.signature'}:{data:{workspaceId:'w'.repeat(24),value:'private-value'}})),/workspace_or_credential_mismatch/);
  await assert.rejects(credential({...env,ACTIONS_ID_TOKEN_REQUEST_URL:'https://evil.example.com/token'},request),/oidc_unavailable/);
});

test('Prisma 8 management workspace prefix is equivalent only for the pinned identity',async()=>{
  const exchange=workspaceId=>{let n=0;return async()=>Response.json(++n===1?{value:'jwt.fixture.signature'}:{data:{workspaceId,value:'x'.repeat(40)}});};
  assert.equal(await credential(env,exchange('wksp_'+workspace)),'x'.repeat(40));
  await assert.rejects(credential(env,exchange('wksp_'+'w'.repeat(24))),/workspace_or_credential_mismatch/);
  for(const value of ['wksp_wksp_'+workspace,workspace.toUpperCase(),workspace+' '])
    await assert.rejects(credential(env,exchange(value)),/workspace_id_invalid/);
  await assert.rejects(credential(env,exchange(undefined)),/workspace_id_missing/);
});
test('pinned CLI v8 project-list item and service liveUrl shapes are supported',()=>{
  const id='proj_efbzvt9xba8c7om7od49smet';
  const items=[{name:'fbmn-order',id:'proj_'+'o'.repeat(24),status:null},
    {name:'fbmn-control',id,status:null}];
  assert.deepEqual(targets({ok:true,result:{items}}),[{name:'fbmn-order',id:items[0].id},{name:'fbmn-control',id}]);
  assert.equal(commands(id).services[3],id);
  assert.throws(()=>targets({ok:true,result:{items:[items[0],{...items[1],id:'proj_'+'x'.repeat(24)}]}}),/control_project_mismatch/);
  assert.throws(()=>targets({ok:true,result:{items:[...items,items[1]]}}));
  assert.throws(()=>targets({ok:true,result:{items:[items[0],{...items[1],name:'other'}]}}));
  assert.throws(()=>targets({ok:true,result:{items:[{...items[0],id:id.replace(/^proj_/, '')},items[1]]}}));
  const services=publicRows({ok:true,result:{services:[{id:'svc_1',name:'api',liveUrl:'https://control.example.com'},
    {id:'svc_2',liveUrl:'https://control.example.com/?token=PRIVATE-CANARY'}]}},'services');
  assert.equal(services[0].origin,'https://control.example.com');
  assert.equal(services[1].origin,undefined);
  assert.ok(!JSON.stringify(services).includes('PRIVATE-CANARY'));
});

test('pinned env list reads variables metadata instead of display items',()=>{
  const raw={ok:true,result:{items:[{name:'DATABASE_URL (production)',id:'env_1'}],
    variables:[{key:'DATABASE_URL',id:'env_1',source:'production',value:'PRIVATE-CANARY'}]}};
  assert.deepEqual(publicRows(raw,'variables'),[{name:'DATABASE_URL'}]);
  assert.throws(()=>publicRows({ok:true,result:{items:raw.result.items}},'variables'),/invalid_inventory_shape/);
  assert.deepEqual(publicRows({ok:true,result:{branches:[{id:'br_1',name:'main',role:'production'}]}},'branches'),
    [{id:'br_1',name:'main',role:'production'}]);
});
