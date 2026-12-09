'use strict';
// Execute the actual compiled Order connector against the actual Control HTTP
// service. Only DNS-to-loopback routing and lost replies/outages are injected.
// No production URL, token, database, provider account or preview is used.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {once} = require('node:events');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join, resolve} = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {createDb} = require('../dist/src/db');
const {Registry} = require('../dist/src/registry');
const {Connector} = require('../dist/src/connector');
const {AdminAuth} = require('../dist/src/admin-auth');
const {controlService, resolverService} = require('../dist/src/service');
const {newSecret} = require('../dist/src/validation');

assert.ok(process.env.FBMN_ORDER_ROOT, 'FBMN_ORDER_ROOT must name the reviewed Order backend checkout');
assert.equal(process.env.NODE_ENV, 'test', 'integration is local/CI only');
const orderRoot = resolve(process.env.FBMN_ORDER_ROOT);
const orderDb = require(join(orderRoot, 'dist/src/db'));
const {readConnectorConfig, prepareConnector, runConnectorOnce} = require(join(orderRoot, 'dist/src/control-connector'));
const {claimControlOwner, applyControlCommand} = require(join(orderRoot, 'dist/src/control-commands'));
const actor = {subject: 'integration-platform-admin', email: 'platform@example.com'};
const controlOrigin = 'https://control.example.com';
const linkOrigin = 'https://links.example.com';

function inventory(id) {
  const a = id === 'npp-a';
  return {
    repoId: a ? 1001 : 1002, repoOwnerId: 100, releaseIssue: 2,
    repoFullName: 'integration/' + id, displayName: id,
    apiOrigin: 'https://api-' + id + '.example.com', pagesOrigin: 'https://' + id + '.pages.dev',
    imageOrigin: 'https://image-' + id + '.example.com', releaseOrigin: 'https://release-' + id + '.example.com',
    tursoUrl: 'libsql://' + id + '.turso.io',
    neonAuthUrl: 'https://ep-' + id + '.neonauth.us-east-1.aws.neon.build/neondb/auth',
    adminApplicationId: 'vn.fbmn.' + id.replace('-', ''),
    prismaProjectId: 'prisma-' + id, prismaServiceId: 'service-' + id,
    databaseProjectId: 'group-' + id, databaseId: 'db-' + id,
    cloudflareAccountId: 'a'.repeat(32), pagesProject: id,
    imageWorker: 'img-' + id, imageBucket: 'img-' + id,
    releaseWorker: 'apk-' + id, releaseBucket: 'apk-' + id,
    neonProjectId: 'neon-' + id, firebaseAdminProjectId: 'firebase-' + id,
    firebaseAdminAppId: '1:' + (a ? '100' : '200') + ':android:abcdef',
    adminSignerSha256: (a ? 'a' : 'b').repeat(64),
  };
}
function migrate(root, url) {
  assert.ok(url.startsWith('file:'), 'never migrate a remote integration target');
  const result = spawnSync(process.execPath, [join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
    cwd: root, encoding: 'utf8', env: {...process.env, NODE_ENV: 'test', DATABASE_URL: url, TURSO_DATABASE_URL: url},
  });
  assert.equal(result.status, 0, result.stderr || 'isolated local migration failed');
}
async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
async function close(server) {
  if (!server?.listening) return;
  await new Promise((done, reject) => {
    server.close(error => error ? reject(error) : done());
    server.closeAllConnections();
  });
}
async function post(origin, path, body, token) {
  return fetch(origin + path, {method: 'POST', redirect: 'error',
    headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {})},
    body: JSON.stringify(body)});
}

test('actual Order connector + Control HTTP: two isolated NPPs, durable recovery, Owner lifecycle and resolver', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fbmn-cross-repo-'));
  const urls = {control: 'file:' + join(dir, 'control.db'), a: 'file:' + join(dir, 'a.db'), b: 'file:' + join(dir, 'b.db')};
  let db, a, b, registry, control, resolver, localControl, localResolver;
  let ca, cb, routeA, routeB, offline = false;
  const drop = new Set();
  const captured = new Map();
  const lookup = newSecret();
  const privateValues = [lookup];
  const auth = new AdminAuth('https://ep-control.neonauth.us-east-1.aws.neon.tech/neondb/auth', controlOrigin, [actor],
    async () => { throw Error('This connector test must not contact an identity provider'); });
  const transport = async (input, init) => {
    assert.equal(new URL(String(input)).origin, controlOrigin);
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    if (offline) throw Error('injected transport outage');
    const body = JSON.parse(init.body);
    const endpoint = new URL(String(input)).pathname.split('/').at(-1);
    const key = body.instanceId + ':' + endpoint;
    captured.set(key, {body, token: new Headers(init.headers).get('authorization').slice(7)});
    const response = await fetch(String(input).replace(controlOrigin, localControl), init);
    if (response.ok && drop.delete(key)) {
      await response.arrayBuffer(); // The real server has already committed.
      throw Error('injected lost response after commit');
    }
    return response;
  };
  async function openControl() {
    registry = new Registry(db, linkOrigin);
    control = controlService(registry, new Connector(db), auth, lookup);
    localControl = await listen(control);
  }
  async function restartA() {
    await a.$disconnect();
    a = orderDb.createDb({port: 8080, url: urls.a});
    ca = {...ca, enrollmentSecret: undefined};
    await prepareConnector(a, ca);
  }
  async function tickA() { await runConnectorOnce(a, ca, transport); }
  async function issue(type, payload) {
    const command = await registry.enqueue('npp-a', {type, payload}, actor);
    await tickA(); // Poll, execute and ACK using the Order implementation.
    await tickA(); // Observe actual state after the ACK, not a synthetic heartbeat.
    assert.equal((await db.command.findUniqueOrThrow({where: {id: command.commandId}})).status, 'APPLIED');
    return command;
  }
  async function route(action) {
    const last = await db.routeCode.findFirstOrThrow({where: {instanceId: 'npp-a'}, orderBy: {revision: 'desc'}});
    return registry.route('npp-a', {action, expectedRevision: last.revision, expectedCode: last.code, expectedState: last.state}, actor);
  }
  try {
    migrate(resolve(__dirname, '..'), urls.control);
    migrate(orderRoot, urls.a);
    migrate(orderRoot, urls.b);
    db = createDb(urls.control);
    a = orderDb.createDb({port: 8080, url: urls.a});
    b = orderDb.createDb({port: 8080, url: urls.b});
    await openControl();
    resolver = resolverService(controlOrigin, lookup, (input, init) => fetch(String(input).replace(controlOrigin, localControl), init));
    localResolver = await listen(resolver);
    const configs = [];
    for (const id of ['npp-a', 'npp-b']) {
      const created = await registry.create({instanceId: id, inventory: inventory(id), verificationRef: 'fixture-' + id,
        logoKey: 'branding/fbmn-transparent-logo.webp', contact: null}, actor);
      if (id === 'npp-a') routeA = created.route; else routeB = created.route;
      const pair = await registry.pairing(id, actor);
      const wrap = newSecret();
      privateValues.push(pair.enrollmentSecret, wrap);
      configs.push(readConnectorConfig({NODE_ENV: 'test', FBMN_INSTANCE_ID: id, FBMN_BUILD_SHA: 'a'.repeat(40),
        FBMN_CONTROL_ORIGIN: controlOrigin, FBMN_CONTROL_WRAP_KEY: wrap,
        FBMN_CONTROL_ENROLLMENT_SECRET: pair.enrollmentSecret, FBMN_CONTROL_INVENTORY_JSON: JSON.stringify(inventory(id))}));
    }
    [ca, cb] = configs;
    await prepareConnector(a, ca);
    await prepareConnector(b, cb);
    await assert.rejects(prepareConnector(a, cb));
    drop.add('npp-a:enroll');
    await assert.rejects(tickA(), /lost response/);
    assert.equal((await db.instance.findUniqueOrThrow({where: {id: 'npp-a'}})).generation, 1);
    assert.equal((await a.controlConnectorState.findUniqueOrThrow({where: {id: 'local'}})).enrolled, false);
    await restartA();
    await tickA();
    await runConnectorOnce(b, cb, transport);
    assert.equal((await registry.detail('npp-a')).connection, 'ONLINE');
    assert.equal((await registry.detail('npp-b')).connection, 'ONLINE');
    assert.equal((await post(localResolver, '/api/v1/resolve', {code: routeA.code, protocolVersion: 1})).status, 404);
    assert.notEqual(routeA.code, routeB.code);
    t.diagnostic('Real enrollment recovered after a lost reply and database-client restart; NPP B enrolled independently.');

    const initial = await issue('OWNER_INVITE', {expectedOwnerId: null, email: 'owner-a@example.com', subject: 'neon-owner-a', verificationRef: 'identity-a'});
    assert.equal((await registry.detail('npp-a')).pendingOwner.commandId, initial.commandId);
    await assert.rejects(applyControlCommand(b, 'npp-b', initial));
    const identity = {subject: 'neon-owner-a', email: 'owner-a@example.com', name: 'Fixture Owner', sessionCreatedAt: new Date()};
    assert.equal(await claimControlOwner(b, identity), false);
    assert.equal(await claimControlOwner(a, {...identity, subject: 'wrong-subject'}), false);
    assert.equal(await claimControlOwner(a, identity), true);
    await tickA();
    const ownerId = (await a.adminGrant.findUniqueOrThrow({where: {ownerSlot: 'OWNER'}})).userId;
    assert.equal((await registry.detail('npp-a')).owner.id, ownerId);
    await issue('RESUME', {expectedAccessRevision: 1});
    await route('ACTIVATE');
    let response = await post(localResolver, '/api/v1/resolve', {code: routeA.code, protocolVersion: 1});
    assert.equal(response.status, 200);
    const publicRoute = (await response.json()).route;
    assert.equal(publicRoute.instanceId, 'npp-a');
    assert.equal(publicRoute.authIssuer, ca.inventory.neonAuthUrl);
    assert.equal(publicRoute.apiOrigin, ca.inventory.apiOrigin);
    assert.equal(routeA.link, linkOrigin + '/npp/' + publicRoute.code);
    assert.equal((await post(localResolver, '/api/v1/resolve', {code: routeB.code, protocolVersion: 1})).status, 404);
    assert.equal((await post(localResolver, '/admin/v1/list', {query: '', offset: 0})).status, 404);
    assert.equal((await b.nppAccessState.findUniqueOrThrow({where: {id: 'local'}})).paused, true);
    assert.equal(await b.adminGrant.count(), 0);

    const pause = await registry.enqueue('npp-a', {type: 'PAUSE', payload: {expectedAccessRevision: 2}}, actor);
    drop.add('npp-a:ack');
    await assert.rejects(tickA(), /lost response/);
    assert.equal((await a.nppAccessState.findUniqueOrThrow({where: {id: 'local'}})).paused, true);
    assert.equal((await a.controlCommandReceipt.findUniqueOrThrow({where: {commandId: pause.commandId}})).acked, false);
    await restartA();
    await tickA();
    assert.equal((await a.controlCommandReceipt.findUniqueOrThrow({where: {commandId: pause.commandId}})).acked, true);
    assert.equal((await registry.detail('npp-a')).actualPaused, true);
    assert.equal((await post(localResolver, '/api/v1/resolve', {code: routeA.code, protocolVersion: 1})).status, 404);
    await issue('OWNER_LOCK', {expectedOwnerId: ownerId});
    await restartA();
    offline = true;
    await assert.rejects(tickA(), /outage/);
    assert.equal((await a.user.findUniqueOrThrow({where: {id: ownerId}})).active, false);
    assert.equal((await a.nppAccessState.findUniqueOrThrow({where: {id: 'local'}})).paused, true);
    await db.instance.update({where: {id: 'npp-a'}, data: {lastHeartbeat: new Date(Date.now() - 120000)}});
    assert.equal((await registry.detail('npp-a')).connection, 'OFFLINE');
    await assert.rejects(registry.enqueue('npp-a', {type: 'RESUME', payload: {expectedAccessRevision: 3}}, actor));
    const queued = await registry.enqueue('npp-a', {type: 'PAUSE', payload: {expectedAccessRevision: 3}}, actor);
    assert.equal(queued.status, 'PENDING');
    offline = false;
    await tickA(); await tickA();
    await issue('OWNER_UNLOCK', {expectedOwnerId: ownerId});
    const access = await a.nppAccessState.findUniqueOrThrow({where: {id: 'local'}});
    await issue('RESUME', {expectedAccessRevision: access.revision});
    t.diagnostic('Real ACK retry is idempotent; pause/Owner lock survive restart and outage; offline restrictive command is delivered on recovery.');

    await issue('OWNER_REPLACE', {expectedOwnerId: ownerId, email: 'next-a@example.com', subject: 'neon-next-a', verificationRef: 'identity-next-a'});
    assert.equal(await claimControlOwner(a, {subject: 'neon-next-a', email: 'next-a@example.com', name: 'Next Owner', sessionCreatedAt: new Date()}), true);
    await tickA();
    const nextOwner = (await a.adminGrant.findUniqueOrThrow({where: {ownerSlot: 'OWNER'}})).userId;
    assert.notEqual(nextOwner, ownerId);
    assert.equal(await a.adminGrant.count({where: {ownerSlot: 'OWNER'}}), 1);
    assert.equal((await a.user.findUniqueOrThrow({where: {id: ownerId}})).active, false);
    assert.equal((await registry.detail('npp-a')).owner.id, nextOwner);
    assert.equal(await b.user.count(), 0);

    const old = captured.get('npp-a:poll');
    privateValues.push(old.token);
    await a.controlConnectorState.update({where: {id: 'local'}, data: {rotatedAt: new Date(0)}});
    drop.add('npp-a:rotate');
    await assert.rejects(tickA(), /lost response/);
    assert.equal((await db.instance.findUniqueOrThrow({where: {id: 'npp-a'}})).generation, 2);
    response = await post(localControl, '/v1/connector/confirm', {
      protocolVersion: 1, instanceId: 'npp-a', requestId: randomUUID(), credentialId: old.body.credentialId, generation: old.body.generation,
    }, old.token);
    assert.equal(response.status, 401);
    await restartA(); await tickA();
    const rotated = await a.controlConnectorState.findUniqueOrThrow({where: {id: 'local'}});
    assert.equal(rotated.generation, 2); assert.equal(rotated.nextCredentialId, null);
    assert.equal((await b.controlConnectorState.findUniqueOrThrow({where: {id: 'local'}})).generation, 1);
    const replay = captured.get('npp-a:poll');
    privateValues.push(replay.token);
    assert.equal((await post(localControl, '/v1/connector/poll', replay.body, replay.token)).status, 409);
    assert.equal((await post(localControl, '/v1/connector/confirm', {
      protocolVersion: 1, instanceId: 'npp-b', requestId: randomUUID(), credentialId: replay.body.credentialId, generation: replay.body.generation,
    }, replay.token)).status, 401);

    ca = {...ca, inventory: {...ca.inventory, adminVersion: '1.2.3+4', backupStatus: 'verified', backupReference: 'local-fixture-backup', backupAt: new Date().toISOString()}};
    await tickA();
    const observed = (await registry.detail('npp-a')).observed;
    assert.equal(observed.adminVersion, '1.2.3+4');
    assert.equal(observed.backupReference, 'local-fixture-backup');
    await assert.rejects(runConnectorOnce(a, {...ca, inventory: {...ca.inventory, tursoUrl: cb.inventory.tursoUrl}}, transport));
    const currentAccess = await a.nppAccessState.findUniqueOrThrow({where: {id: 'local'}});
    const expired = await registry.enqueue('npp-a', {type: 'PAUSE', payload: {expectedAccessRevision: currentAccess.revision}}, actor);
    await db.command.update({where: {id: expired.commandId}, data: {
      issuedAt: new Date(Date.now() - 1000000), expiresAt: new Date(Date.now() - 100000),
    }});
    await tickA(); await tickA();
    const failed = await db.command.findUniqueOrThrow({where: {id: expired.commandId}});
    assert.equal(failed.status, 'FAILED'); assert.equal(failed.errorCode, 'expired');
    assert.equal((await a.nppAccessState.findUniqueOrThrow({where: {id: 'local'}})).paused, false);
    assert.equal(await b.controlCommandReceipt.count(), 0);

    // The expired PAUSE leaves Registry desiredPaused=true. Clear it through the
    // real command/ACK path so an unrelated pause cannot make REVOKE look correct.
    await issue('RESUME', {expectedAccessRevision: currentAccess.revision});
    assert.equal((await db.instance.findUniqueOrThrow({where: {id: 'npp-a'}})).desiredPaused, false);
    assert.equal((await post(localResolver, '/api/v1/resolve', {code: routeA.code, protocolVersion: 1})).status, 200);
    assert.equal((await db.routeCode.findFirstOrThrow({where: {instanceId: 'npp-a', code: routeA.code}})).state, 'ACTIVE');
    await route('REVOKE');
    assert.equal((await db.routeCode.findFirstOrThrow({where: {instanceId: 'npp-a', code: routeA.code}})).state, 'REVOKED');
    assert.equal((await post(localResolver, '/api/v1/resolve', {code: routeA.code, protocolVersion: 1})).status, 404);
    await close(control); await db.$disconnect();
    db = createDb(urls.control); await openControl();
    await restartA(); await tickA();
    assert.equal((await registry.detail('npp-a')).owner.id, nextOwner);
    assert.equal((await registry.detail('npp-a')).generation, 2);
    assert.equal((await a.nppAccessState.findUniqueOrThrow({where: {id: 'local'}})).paused, false);
    assert.equal((await db.routeCode.findFirstOrThrow({where: {instanceId: 'npp-a', code: routeA.code}})).state, 'REVOKED');
    assert.equal((await post(localResolver, '/api/v1/resolve', {code: routeA.code, protocolVersion: 1})).status, 404);
    const detail = JSON.stringify(await registry.detail('npp-a'));
    const stored = await db.instance.findUniqueOrThrow({where: {id: 'npp-a'}});
    assert.equal(stored.desiredPaused, false);
    for (const value of [...privateValues, stored.credentialHash]) assert.ok(!detail.includes(value), 'registry detail must not disclose secrets or hashes');
    assert.ok(!JSON.stringify(publicRoute).includes('inventory'));
    t.diagnostic('Credential rotation, replay rejection, Owner replacement, metadata heartbeat, expiry and route revocation survive real Control/NPP DB-client restarts.');
  } finally {
    await close(resolver); await close(control);
    await Promise.all([a?.$disconnect(), b?.$disconnect(), db?.$disconnect()]);
    rmSync(dir, {recursive: true, force: true});
  }
});