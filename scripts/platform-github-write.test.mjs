import assert from 'node:assert/strict';
import {test} from 'node:test';
import {githubWriteDiagnostic} from './platform-provision.mjs';

test('successful GitHub writes do not emit subprocess output',()=>{
 assert.equal(githubWriteDiagnostic({status:0,stdout:'private',stderr:'private'},'secret'),null);
 assert.equal(githubWriteDiagnostic({status:0},'receipt'),null);
});
test('GitHub public-key and write failures retain only phase and HTTP status',()=>{
 const secret='do-not-disclose-token-or-body';
 for(const status of [401,403,404,422,429,500]){
  assert.equal(githubWriteDiagnostic({status:1,stderr:'failed to fetch public key: '+secret+' (HTTP '+status+')'},'secret'),'github_secret_public_key_http_'+status);
  assert.equal(githubWriteDiagnostic({status:1,stderr:'failed to set secret "NAME": '+secret+' (HTTP '+status+')'},'secret'),'github_secret_write_http_'+status);
  assert.equal(githubWriteDiagnostic({status:1,stderr:secret+' (HTTP '+status+')'},'receipt'),'github_receipt_write_http_'+status);
 }
});
test('process failures are distinct from provider authorization failures',()=>{
 for(const [code,label] of Object.entries({ENOENT:'cli_missing',EACCES:'cli_not_executable',ETIMEDOUT:'cli_timeout',ENOBUFS:'cli_output_limit'}))
  assert.equal(githubWriteDiagnostic({status:null,error:{code,message:'private'}},'secret'),'github_secret_'+label);
 assert.equal(githubWriteDiagnostic({status:null,signal:'SIGTERM',stderr:'private'},'secret'),'github_secret_cli_interrupted');
 assert.equal(githubWriteDiagnostic({status:1,stderr:'failed to read from standard input: private'},'secret'),'github_secret_stdin_failed');
});
test('unknown stderr, URLs, keys, stack traces and workflow commands never pass through',()=>{
 for(const result of [undefined,{}, {status:1,stderr:'secret https://private.example/?token=abc\n::error::private'},
  {status:1,error:{code:'secret',message:'private'}}, {status:1,stderr:Buffer.from('private')},
  {status:1,stderr:'x'.repeat(65536)+' (HTTP 403)'}]){
  const out=githubWriteDiagnostic(result,'secret');
  assert.equal(out,'github_secret_write_failed');
  assert.match(out,/^[a-z_]+$/);
 }
 assert.throws(()=>githubWriteDiagnostic({status:1},'secret-token-value'),/github_write_kind_invalid/);
});
