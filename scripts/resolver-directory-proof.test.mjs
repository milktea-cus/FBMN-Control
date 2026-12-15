import {test} from 'node:test';
import assert from 'node:assert/strict';
import {directoryUrl,directoryProof,verifyDirectoryProof} from './resolver-directory-proof.mjs';
test('directory runtime proof binds exact role, URL and independently injected token',()=>{
 const env={FBMN_RESOLVER_DB_URL:directoryUrl,FBMN_RESOLVER_DB_AUTH_TOKEN:'a'.repeat(50)};
 const writer=directoryProof('writer',env);
 assert.doesNotThrow(()=>verifyDirectoryProof(writer,env,'writer'));
 assert.doesNotThrow(()=>verifyDirectoryProof(undefined,{},'writer'));
 assert.throws(()=>verifyDirectoryProof(undefined,env,'writer'));
 assert.throws(()=>verifyDirectoryProof(writer,env,'reader'));
 assert.throws(()=>verifyDirectoryProof(writer,{...env,FBMN_RESOLVER_DB_AUTH_TOKEN:'b'.repeat(50)},'writer'));
 assert.throws(()=>verifyDirectoryProof(writer,{...env,FBMN_RESOLVER_DB_URL:'libsql://fbmn-control-milktea.aws-ap-southeast-1.turso.io'},'writer'));
 assert.throws(()=>verifyDirectoryProof(writer,{FBMN_RESOLVER_DB_URL:directoryUrl},'writer'));
});
