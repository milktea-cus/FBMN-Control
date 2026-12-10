import {test} from 'node:test';
import assert from 'node:assert/strict';
import {credential,cliResult,diagnostic,workspace} from './prisma-inventory.mjs';
const env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',
  GITHUB_REPOSITORY_OWNER_ID:'301684921',GITHUB_ACTOR_ID:'301684921',GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_REF:'refs/heads/main',GITHUB_SHA:'a'.repeat(40),
  ACTIONS_ID_TOKEN_REQUEST_URL:'https://fixture.actions.githubusercontent.com/token',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN:'PRIVATE-CANARY'};
async function captured(run) { try { await run(); assert.fail('Expected inspection failure'); } catch(error) { return diagnostic(error); } }
test('authentication denial identifies the stage and HTTP status, never its body',async()=>{
  assert.deepEqual(await captured(()=>credential(env,async()=>new Response('PRIVATE-CANARY',{status:401}))),
    {code:'provider_auth_failed',phase:'github_oidc',httpStatus:401});
  let calls=0;
  assert.deepEqual(await captured(()=>credential(env,async()=>++calls===1?Response.json({value:'jwt.fixture.signature'}):
    new Response('PRIVATE-CANARY',{status:403}))),{code:'provider_auth_failed',phase:'prisma_exchange',httpStatus:403});
});
test('workspace and credential format checks are distinguishable without printing data',async()=>{
  for(const [data,phase] of [[{workspaceId:'w'.repeat(24),value:'x'.repeat(40)},'prisma_workspace'],
    [{workspaceId:workspace,value:'PRIVATE-CANARY\n'},'prisma_credential']]) {
    let calls=0;
    const result=await captured(()=>credential(env,async()=>Response.json(++calls===1?{value:'jwt.fixture.signature'}:{data})));
    assert.deepEqual(result,{code:'workspace_or_credential_mismatch',phase});
  }
});
test('network exceptions, malformed bodies and over-limit streams never leak credentials',async()=>{
  assert.deepEqual(await captured(()=>credential(env,async()=>{throw new Error('PRIVATE-CANARY');})),
    {code:'provider_network_failed',phase:'github_oidc'});
  for(const body of ['PRIVATE-CANARY','x'.repeat(65537)]) {
    assert.deepEqual(await captured(()=>credential(env,async()=>new Response(body))),
      {code:'provider_auth_invalid',phase:'github_oidc'});
  }
});
test('CLI failure diagnostics suppress stdout, stderr, paths and unexpected exceptions',async()=>{
  assert.deepEqual(await captured(()=>cliResult({status:1,stdout:'PRIVATE-CANARY',stderr:'PRIVATE-CANARY'},'projects')),
    {code:'cli_read_failed',phase:'projects'});
  assert.deepEqual(await captured(()=>cliResult({status:0,stdout:'PRIVATE-CANARY'},'services')),
    {code:'cli_json_invalid',phase:'services'});
  assert.deepEqual(diagnostic(new Error('PRIVATE-CANARY')), {code:'internal_error',phase:'inspection'});
  assert.deepEqual(diagnostic({code:'PRIVATE-CANARY',phase:'PRIVATE-CANARY',httpStatus:401}),
    {code:'internal_error',phase:'inspection'});
});

test('missing and malformed exchanged workspace identities fail without emitting the response',async()=>{
  for(const [value,code] of [[undefined,'workspace_id_missing'],['PRIVATE-CANARY','workspace_id_invalid'],[{},'workspace_id_invalid']]){
    let calls=0;
    const result=await captured(()=>credential(env,async()=>Response.json(++calls===1?{value:'jwt.fixture.signature'}:{data:{workspaceId:value,value:'PRIVATE-CANARY'}})));
    assert.deepEqual(result,{code,phase:'prisma_workspace'});
    assert.ok(!JSON.stringify(result).includes('PRIVATE-CANARY'));
  }
});
