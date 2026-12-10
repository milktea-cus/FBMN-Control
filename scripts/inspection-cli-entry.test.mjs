import {test} from 'node:test';
import assert from 'node:assert/strict';
import {platformCliPath} from './prisma-inventory.mjs';
// Published package manifest for prisma@8.0.0-rc.40 at upstream commit
// 0cdd743a3abc9f5999dd8f99965068494776036a declares ./dist/prisma.js.
test('platform inspection executes the pinned Prisma 8 binary, not the ORM 6 layout',()=>{
  assert.equal(platformCliPath('/runner/temp'), '/runner/temp/fbmn-prisma-cli/node_modules/prisma/dist/prisma.js');
  assert.ok(!platformCliPath('/runner/temp').includes('/build/index.js'));
});
