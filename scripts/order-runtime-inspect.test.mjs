import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectionEnvironment,inspectionFrames,inspectionComplete} from './order-runtime-inspect.mjs';
const fixture={DATABASE_URL:'libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io',TURSO_AUTH_TOKEN:'fixture-only',
 FBMN_PRODUCTION_ENABLED:'true',FBMN_EXPECTED_TURSO_URL:'libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io',
 FBMN_CONTROL_ORIGIN:'https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build'};
test('inspection child receives only exact Order recovery inputs, no platform or pairing credentials',()=>{
 const result=inspectionEnvironment({...fixture,FBMN_GITHUB_CONFIG_TOKEN:'private',FBMN_PRISMA_PROVISION_TOKEN:'private',
  FBMN_CONTROL_ENROLLMENT_SECRET:'private',FBMN_ADMIN_FCM_SERVICE_ACCOUNT:'private',PATH:'/evil',NODE_OPTIONS:'--require evil'});
 assert.deepEqual(result,fixture);
 assert.throws(()=>inspectionEnvironment({...fixture,DATABASE_URL:'libsql://other.turso.io'}));
 assert.throws(()=>inspectionEnvironment({...fixture,FBMN_CONTROL_ORIGIN:'https://evil.example'}));
 assert.throws(()=>inspectionEnvironment({...fixture,TURSO_AUTH_TOKEN:null}));
 assert.throws(()=>inspectionEnvironment(null));
});
test('only fixed typed diagnostic frames leave the child',()=>{
 const frames=inspectionFrames([
  'private token and email@example.invalid',
  JSON.stringify({phase:'schema',code:'started'}),
  JSON.stringify({phase:'schema',code:'P1000'}),
  JSON.stringify({phase:'schema',code:'private token'}),
  JSON.stringify({phase:'schema',code:'failed',message:'private'}),
  JSON.stringify({phase:'private',code:'ok'})
 ].join('\n'));
 assert.deepEqual(frames,[{phase:'schema',code:'started'},{phase:'schema',code:'P1000'}]);
 assert.equal(inspectionComplete(0,frames),false);
 const ok=['imports','configuration','schema','orm','complete'].map(phase=>({phase,code:'ok'}));
 assert.equal(inspectionComplete(0,ok),true);
 assert.equal(inspectionComplete(1,ok),false);
 assert.equal(inspectionComplete(0,ok.filter(x=>x.phase!=='schema')),false);
 assert.equal(inspectionComplete(0,[{phase:'complete',code:'ok'}]),false);
 assert.equal(inspectionFrames(Array(100).fill(JSON.stringify({phase:'imports',code:'started'})).join('\n')).length,10);
});
