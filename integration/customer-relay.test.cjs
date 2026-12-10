'use strict';
// Real Order authentication/routes/outbox and real Relay HTTP/persistence.
// Only the external identity provider, FCM delivery and network faults are
// fixtures. No cloud preview, production URL, migration or credential is used.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {once}=require('node:events');
const {mkdtempSync,readFileSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join,resolve}=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash,generateKeyPairSync,randomBytes,randomUUID,sign}=require('node:crypto');
const {Relay,relayService}=require('../dist/src/relay');
assert.equal(process.env.NODE_ENV,'test');assert.ok(process.env.FBMN_ORDER_ROOT);
const root=resolve(process.env.FBMN_ORDER_ROOT);
const {createDb}=require(join(root,'dist/src/db'));
const {createApi}=require(join(root,'dist/src/server'));
const {NeonAuth}=require(join(root,'dist/src/neon-auth'));
const {CustomerRelay,customerRelayRoutes}=require(join(root,'dist/src/customer-relay'));
const {enqueuePush,deliverPushBatch}=require(join(root,'dist/src/push-worker'));
const {relayReference}=require(join(root,'dist/src/relay-reference'));
const hash=v=>createHash('sha256').update(v).digest('hex');
const secret=()=>randomBytes(32).toString('base64url');
async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;}
async function close(server){if(!server?.listening)return;await new Promise((done,reject)=>{server.close(e=>e?reject(e):done());server.closeAllConnections();});}
function migrate(url){
  assert.ok(url.startsWith('file:'));
  const result=spawnSync(process.execPath,[join(root,'node_modules/prisma/build/index.js'),'migrate','deploy'],{
    cwd:root,encoding:'utf8',env:{...process.env,NODE_ENV:'test',DATABASE_URL:url,TURSO_DATABASE_URL:url}});
  assert.equal(result.status,0,result.stderr);
}
function installation(){
  const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),der=keys.publicKey.export({format:'der',type:'spki'});
  return {keys,id:hash(der),publicKey:der.toString('base64url')};
}
function proof(device,endpoint,id,revision,token,challenge,userId='same-user-id'){
  const p={instanceId:id,requestId:randomUUID(),issuedAt:new Date().toISOString(),userId,
    installationId:device.id,publicKey:device.publicKey,expectedRevision:revision};
  const hasToken=['challenge','register'].includes(endpoint);
  const canonical=JSON.stringify(['fbmn-relay-v1',endpoint,id,p.requestId,p.issuedAt,device.id,userId,revision,
    hasToken?token:null,...(challenge?[challenge.id,challenge.nonce]:[])]);
  return {...p,...(hasToken?{token}:{}),...(challenge?{challengeId:challenge.id,challengeNonce:challenge.nonce}:{}),
    signature:sign('sha256',Buffer.from(canonical),device.keys.privateKey).toString('base64url')};
}
test('actual Order + Relay HTTP: nonce, renewal, two NPPs, lost reply, outbox, stale logout and restart',async t=>{
  const {createClient}=await import('@libsql/client');
  const dir=mkdtempSync(join(tmpdir(),'fbmn-customer-relay-'));
  const urls={relay:'file:'+join(dir,'relay.db'),a:'file:'+join(dir,'a.db'),b:'file:'+join(dir,'b.db')};
  const tokens={a:secret(),b:secret()},wrap=randomBytes(32),device=installation();
  const scopes=[{instanceId:'npp-a',credentialHash:hash(tokens.a)},{instanceId:'npp-b',credentialHash:hash(tokens.b)}];
  const platformOrigin='https://relay.example.com',fcmtoken='fixture-fcm-token-123456789012345678901234567890';
  const dbs={},servers={},origins={},adapters={};
  let relayDb,relay,relayHttp,relayLocal,dropReply=false,offline=false,fcmOffline=false;
  const messages=[],requests=[];
  const sender=async message=>{
    if(message.challenge){messages.push(message);return 'accepted';}
    if(fcmOffline)return 'retry';
    messages.push(message);return 'accepted';
  };
  async function openRelay(){
    relay=new Relay(relayDb,scopes,wrap,sender);relayHttp=relayService(relay);relayLocal=await listen(relayHttp);
  }
  async function openOrder(name){
    const id='npp-'+name;
    adapters[name]=new CustomerRelay({instanceId:id,origin:platformOrigin,credential:tokens[name]},async(input,init)=>{
      assert.equal(new URL(input).origin,platformOrigin);assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');
      assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+tokens[name]);
      requests.push(JSON.parse(init.body));
      if(offline)throw Error('injected Relay outage');
      const response=await fetch(String(input).replace(platformOrigin,relayLocal),init);
      if(dropReply&&String(input).endsWith('/register')&&response.ok){
        dropReply=false;await response.arrayBuffer();throw Error('injected reply loss after Relay commit');
      }
      return response;
    });
    const neon=new NeonAuth({baseUrl:'https://ep-'+id+'.neonauth.us-east-1.aws.neon.build/db/auth',origin:'https://'+id+'.pages.dev'},
      async(input,init)=>{
        assert.equal(String(input),'https://ep-'+id+'.neonauth.us-east-1.aws.neon.build/db/auth/get-session?disableCookieCache=true');
        const cookie=new Headers(init.headers).get('cookie');
        if(cookie!=='__Secure-neon-auth.session_token=session-'+name&&cookie!=='__Secure-neon-auth.session_token=renewed-'+name)
          return new Response('{}',{status:401});
        return new Response(JSON.stringify({user:{id:'subject-'+name,email:name+'@example.com',name:'Fixture '+name,emailVerified:true},
          session:{userId:'subject-'+name,createdAt:new Date(Date.now()-1000).toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()}}),
          {headers:{'Content-Type':'application/json','Set-Cookie':'__Secure-neon-auth.session_token=renewed-'+name+'; Path=/; Secure; HttpOnly'}});
      });
    servers[name]=createApi(async()=>{},customerRelayRoutes(dbs[name],neon,adapters[name]));
    origins[name]=await listen(servers[name]);
  }
  async function request(name,endpoint,body,token='session-'+name){
    const response=await fetch(origins[name]+'/api/v1/me/relay/'+endpoint,{method:'POST',redirect:'error',
      headers:{'Content-Type':'application/json','X-Tando-Client':'android',Authorization:'Bearer '+token},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json(),renewal:response.headers.get('x-tando-session')};
  }
  const signed=(endpoint,name,revision,token=fcmtoken,challenge)=>proof(device,endpoint,'npp-'+name,revision,token,challenge);
  async function notification(name,label){
    const now=new Date(Date.now()+1000);
    await dbs[name].notification.create({data:{id:label,userId:'same-user-id',kind:'ORDER_STATUS',title:'Private title '+name,
      body:'Private business data '+name,dedupeKey:label,createdAt:now}});
    return new Date(now.getTime()+1000);
  }
  try{
    relayDb=createClient({url:urls.relay});await relayDb.executeMultiple(readFileSync(resolve(__dirname,'../relay/schema.sql'),'utf8'));
    await openRelay();
    for(const name of ['a','b']){
      migrate(urls[name]);dbs[name]=createDb({port:8080,url:urls[name]});
      await dbs[name].nppAccessState.update({where:{id:'local'},data:{paused:false}});
      await dbs[name].user.create({data:{id:'same-user-id',authSubject:'subject-'+name,email:name+'@example.com',role:'CUSTOMER'}});
      await openOrder(name);
    }
    assert.notEqual(dbs.a,dbs.b);
    let result=await request('a','status',signed('status','a',0));
    assert.equal(result.status,200);assert.deepEqual(result.body,{bindingRevision:0,active:false});assert.equal(result.renewal,'renewed-a');
    assert.equal((await request('b','status',signed('status','b',0),'session-a')).status,401);
    assert.equal((await request('a','status',signed('status','b',0))).status,400);
    assert.equal((await request('a','status',proof(device,'status','npp-a',0,null,null,'foreign-user'))).status,400);
    assert.equal((await request('a','status',{...signed('status','a',0),expectedRevision:1})).status,400);
    assert.equal((await request('a','register',signed('register','a',0))).body.error,'token_proof_required');
    result=await request('a','challenge',signed('challenge','a',0));assert.equal(result.status,200);
    const challenge=messages.at(-1).challenge;
    assert.equal(result.body.challengeId,challenge.id);assert.deepEqual(Object.keys(result.body).sort(),['challengeId','expiresAt']);
    assert.ok(!JSON.stringify(result.body).includes(challenge.nonce));
    const storedChallenge=(await relayDb.execute('SELECT * FROM relay_challenge')).rows[0];
    assert.ok(!JSON.stringify(storedChallenge).includes(challenge.nonce));
    const wrong=await request('a','register',signed('register','a',0,fcmtoken,{id:challenge.id,nonce:secret()}));
    assert.equal(wrong.status,503);assert.equal(wrong.body.error,'relay_unavailable');assert.equal(wrong.renewal,'renewed-a');
    dropReply=true;
    result=await request('a','register',signed('register','a',0,fcmtoken,challenge));
    assert.equal(result.status,503);assert.equal(await dbs.a.deviceToken.count(),0);
    result=await request('a','status',signed('status','a',0));assert.deepEqual(result.body,{bindingRevision:1,active:true});
    const registration=signed('register','a',1);
    result=await request('a','register',registration);assert.equal(result.status,200);assert.equal(result.body.bindingRevision,2);
    assert.equal((await request('a','register',registration)).status,409);
    let binding=await dbs.a.deviceToken.findUniqueOrThrow({where:{id:'relay/'+device.id}});
    assert.equal(binding.token,relayReference(device.id,2));assert.equal(binding.channel,'CUSTOMER');
    assert.equal(await dbs.b.deviceToken.count(),0);
    assert.ok(!JSON.stringify(binding).includes(fcmtoken));
    t.diagnostic('Actual authenticated NPP routes recover a lost Relay commit response; raw tokens and FCM-only nonces are not stored in NPP records.');

    await dbs.a.notification.create({data:{id:'historical-a',userId:'same-user-id',kind:'ORDER_STATUS',title:'Old',body:'Old',dedupeKey:'historical-a',createdAt:new Date(0)}});
    let clock=await notification('a','notification-a');
    let forbiddenSends=0;
    await deliverPushBatch(dbs.a,async()=>{forbiddenSends++;return 'accepted';},clock,true,'native');
    await deliverPushBatch(dbs.a,async()=>{forbiddenSends++;return 'accepted';},clock,true,'web');
    assert.equal(forbiddenSends,0);
    const first=await deliverPushBatch(dbs.a,adapters.a.sender,clock,false,'relay');
    assert.equal(first.accepted,1);assert.equal(await dbs.a.pushDelivery.count({where:{notificationId:'historical-a'}}),0);
    fcmOffline=true;await relay.drainOnce();
    assert.equal((await relayDb.execute('SELECT state FROM relay_delivery')).rows[0].state,'PENDING');
    result=await request('b','register',signed('register','b',2));assert.equal(result.status,200);assert.equal(result.body.bindingRevision,3);
    fcmOffline=false;await relayDb.execute('UPDATE relay_delivery SET lease_until=0');await relay.drainOnce();
    assert.equal((await relayDb.execute('SELECT state FROM relay_delivery')).rows[0].state,'CANCELED');
    assert.equal(messages.filter(m=>!m.challenge).length,0);
    clock=await notification('a','stale-a');
    await deliverPushBatch(dbs.a,adapters.a.sender,clock,false,'relay');
    assert.equal((await dbs.a.deviceToken.findUniqueOrThrow({where:{id:'relay/'+device.id}})).active,false);
    clock=await notification('b','notification-b');
    assert.equal((await deliverPushBatch(dbs.b,adapters.b.sender,clock,false,'relay')).accepted,1);
    await close(relayHttp);relayDb.close();relayDb=createClient({url:urls.relay});await openRelay();
    await close(servers.b);await dbs.b.$disconnect();dbs.b=createDb({port:8080,url:urls.b});await openOrder('b');
    assert.deepEqual((await request('b','status',signed('status','b',3))).body,{bindingRevision:3,active:true});
    await relay.drainOnce();
    assert.deepEqual(messages.filter(m=>!m.challenge),[{token:fcmtoken,instanceId:'npp-b',bindingRevision:3}]);
    assert.ok(!JSON.stringify(messages).includes('Private business'));
    t.diagnostic('Independent real NPP outboxes exclude Admin/Web lanes; stale A deliveries are canceled after B binding, which survives Relay/NPP DB-client restart.');

    result=await request('a','register',signed('register','a',3));assert.equal(result.status,200);assert.equal(result.body.bindingRevision,4);
    assert.equal((await request('a','revoke',signed('revoke','a',2))).status,409);
    binding=await dbs.a.deviceToken.findUniqueOrThrow({where:{id:'relay/'+device.id}});
    assert.equal(binding.active,true);assert.equal(binding.token,relayReference(device.id,4));
    offline=true;assert.equal((await request('a','revoke',signed('revoke','a',4))).status,503);offline=false;
    assert.equal((await dbs.a.deviceToken.findUniqueOrThrow({where:{id:'relay/'+device.id}})).active,false);
    result=await request('a','register',signed('register','a',4));assert.equal(result.body.bindingRevision,5);
    // Arrange otherwise-eligible, already queued work. An empty queue cannot
    // prove PAUSE; exactly this row must send successfully after RESUME.
    clock=await notification('a','paused-a');
    await enqueuePush(dbs.a,clock,false,'relay');
    const deliveryKey={notificationId_deviceId:{notificationId:'paused-a',deviceId:'relay/'+device.id}};
    assert.equal((await dbs.a.pushDelivery.findUniqueOrThrow({where:deliveryKey})).state,'PENDING');
    await dbs.a.nppAccessState.update({where:{id:'local'},data:{paused:true}});
    const before=requests.length;
    assert.equal((await request('a','register',signed('register','a',5))).body.error,'npp_paused');
    assert.equal((await deliverPushBatch(dbs.a,adapters.a.sender,clock,false,'relay')).claimed,0);
    assert.equal(requests.length,before);
    const paused=await dbs.a.pushDelivery.findUniqueOrThrow({where:deliveryKey});
    assert.equal(paused.state,'PENDING');assert.equal(paused.attempts,0);
    await dbs.a.nppAccessState.update({where:{id:'local'},data:{paused:false}});
    assert.equal((await deliverPushBatch(dbs.a,adapters.a.sender,clock,false,'relay')).accepted,1);
    assert.equal((await dbs.a.pushDelivery.findUniqueOrThrow({where:deliveryKey})).state,'SENT');
    // Registration committed before PAUSE, but the handset may not have
    // acknowledged epoch 5. Logout must recover it via a signed status
    // and revoke precisely that epoch without permitting new registrations.
    clock=await notification('a','logout-while-paused-a');
    await enqueuePush(dbs.a,clock,false,'relay');
    const logoutDelivery={notificationId_deviceId:{notificationId:'logout-while-paused-a',deviceId:'relay/'+device.id}};
    assert.equal((await dbs.a.pushDelivery.findUniqueOrThrow({where:logoutDelivery})).state,'PENDING');
    await dbs.a.nppAccessState.update({where:{id:'local'},data:{paused:true}});
    const beforeCleanup=requests.length;
    assert.equal((await request('a','challenge',signed('challenge','a',5))).body.error,'npp_paused');
    assert.equal((await request('a','register',signed('register','a',5))).body.error,'npp_paused');
    assert.equal((await request('a','status',signed('status','b',0))).status,400);
    assert.equal((await request('a','status',proof(device,'status','npp-a',0,null,null,'foreign-user'))).status,400);
    assert.equal(requests.length,beforeCleanup);
    result=await request('a','status',signed('status','a',0));
    assert.equal(result.status,200);assert.deepEqual(result.body,{bindingRevision:5,active:true});
    assert.equal((await request('a','revoke',signed('revoke','a',4))).status,409);
    binding=await dbs.a.deviceToken.findUniqueOrThrow({where:{id:'relay/'+device.id}});
    assert.equal(binding.active,true);assert.equal(binding.token,relayReference(device.id,5));
    assert.deepEqual((await request('a','revoke',signed('revoke','a',5))).body,{bindingRevision:6,active:false});
    assert.equal((await dbs.a.deviceToken.findUniqueOrThrow({where:{id:'relay/'+device.id}})).active,false);
    assert.deepEqual((await request('a','status',signed('status','a',0))).body,{bindingRevision:6,active:false});
    assert.equal((await relayDb.execute('SELECT token_box FROM relay_registration')).rows[0].token_box,null);
    await dbs.a.nppAccessState.update({where:{id:'local'},data:{paused:false}});
    const afterCleanup=requests.length;
    assert.equal((await deliverPushBatch(dbs.a,adapters.a.sender,clock,false,'relay')).accepted,0);
    assert.equal(requests.length,afterCleanup);
    assert.equal((await dbs.a.pushDelivery.findUniqueOrThrow({where:logoutDelivery})).state,'DISCARDED');
    t.diagnostic('PAUSE preserves signed logout status/revoke but blocks challenge/register; stale revoke is harmless and RESUME cannot send the revoked pending delivery.');
    const rotated=fcmtoken+'-rotated';
    result=await request('a','challenge',signed('challenge','a',6,rotated));assert.equal(result.status,200);
    const rotatedProof=messages.at(-1).challenge;
    assert.equal((await request('a','register',signed('register','a',6,rotated,rotatedProof))).body.bindingRevision,7);
    const other=installation();
    assert.equal((await request('a','register',proof(other,'register','npp-a',0,rotated))).status,409);
    const payload=signed('status','a',7);
    const scopeDenied=await fetch(relayLocal+'/v1/relay/status',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+tokens.b},body:JSON.stringify(payload)});
    assert.equal(scopeDenied.status,401);await scopeDenied.arrayBuffer();
    await dbs.a.user.update({where:{id:'same-user-id'},data:{active:false}});
    assert.equal((await request('a','status',signed('status','a',7))).status,403);
    assert.ok(!JSON.stringify(requests).includes('session-a'));assert.ok(!JSON.stringify(requests).includes('renewed-a'));
    t.diagnostic('Stale logout cannot deactivate a newer epoch; offline revoke stops local delivery; pause blocks eligible queued work, then resume delivers the same row.');
  }finally{
    await Promise.all(Object.values(servers).map(close));await close(relayHttp);
    await Promise.all(Object.values(dbs).map(db=>db.$disconnect()));relayDb?.close();rmSync(dir,{recursive:true,force:true});
  }
});
