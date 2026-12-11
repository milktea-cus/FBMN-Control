import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {AdminAuth} from '../dist/src/admin-auth.js';
import {controlService} from '../dist/src/service.js';
const provider='https://ep-control.neonauth.us-east-1.aws.neon.tech/neondb/auth';
const origin='https://control.example.com';
const actor={subject:'control-admin',email:'admin@example.com'};
const fault=code=>error=>error?.code===code;
function harness(respond=()=>Response.json({success:true})){
  const calls=[];
  const auth=new AdminAuth(provider,origin,[actor],async(url,options)=>{
    calls.push({url,options,body:JSON.parse(options.body??'null')});
    return respond(url,options);
  });
  return {auth,calls};
}
const actions=[
  ['request-verification',{email:actor.email},'/email-otp/send-verification-otp',{email:actor.email,type:'email-verification'}],
  ['verify-email',{email:actor.email,otp:'123456'},'/email-otp/verify-email',{email:actor.email,otp:'123456'}],
  ['request-password-reset',{email:actor.email},'/email-otp/request-password-reset',{email:actor.email}],
  ['reset-password',{email:actor.email,otp:'123456',password:'new-password-fixture'},'/email-otp/reset-password',{email:actor.email,otp:'123456',password:'new-password-fixture'}],
];
test('account setup calls only the pinned Neon endpoints with fixed origin and no session',async()=>{
  for(const [action,body,path,payload] of actions){
    const {auth,calls}=harness(()=>Response.json({success:true,status:true,token:'must-not-escape',user:{id:'must-not-escape'}},{headers:{'set-cookie':'must-not-escape'}}));
    assert.deepEqual(await auth.accountAction(action,body),{ok:true});
    assert.equal(calls.length,1);assert.equal(calls[0].url,provider+path);
    assert.deepEqual(calls[0].body,payload);
    assert.equal(calls[0].options.headers.Origin,origin);
    assert.equal(calls[0].options.headers.Cookie,undefined);
    assert.equal(calls[0].options.redirect,'error');assert.equal(calls[0].options.cache,'no-store');
  }
});
test('unknown emails and injected registration/role/provider fields never reach Neon',async()=>{
  for(const [action,body] of actions){
    const {auth,calls}=harness();
    await assert.rejects(auth.accountAction(action,{...body,email:'other@example.com'}),fault('unauthorized'));
    for(const key of ['subject','role','provider','callbackURL','type']){
      await assert.rejects(auth.accountAction(action,{...body,[key]:'injected'}),fault('invalid_request'));
    }
    assert.equal(calls.length,0);
  }
});
test('malformed OTP/password rejected before provider request',async()=>{
  const {auth,calls}=harness();
  for(const otp of ['','12345','1234567','12x456',123456,null]){
    await assert.rejects(auth.accountAction('verify-email',{email:actor.email,otp}),fault('invalid_request'));
  }
  for(const password of ['', 'short', 'x'.repeat(129), null]){
    await assert.rejects(auth.accountAction('reset-password',{email:actor.email,otp:'123456',password}),fault('invalid_request'));
  }
  assert.equal(calls.length,0);
});
test('provider errors and unexpected success bodies are redacted without retries',async()=>{
  for(const [status,code] of [[400,'account_verification_failed'],[401,'account_verification_failed'],[429,'rate_limited'],[500,'auth_unavailable'],[302,'auth_unavailable'],[404,'auth_unavailable']]){
    const {auth,calls}=harness(()=>Response.json({message:'secret-provider-body'},{status}));
    await assert.rejects(auth.accountAction('verify-email',{email:actor.email,otp:'123456'}),error=>error.code===code&&!String(error).includes('secret-provider-body'));
    assert.equal(calls.length,1);
  }
  for(const body of [{success:false},{},null,{status:'true'}]){
    const {auth}=harness(()=>Response.json(body));
    await assert.rejects(auth.accountAction('request-verification',{email:actor.email}),fault('auth_unavailable'));
  }
  const {auth}=harness(()=>{throw Error('secret-provider-body');});
  await assert.rejects(auth.accountAction('request-password-reset',{email:actor.email}),fault('auth_unavailable'));
});
test('sending verification and reset share a per-account rate limit',async()=>{
  const {auth,calls}=harness();
  await auth.accountAction('request-verification',{email:actor.email});
  await auth.accountAction('request-password-reset',{email:actor.email});
  await auth.accountAction('request-verification',{email:actor.email});
  await assert.rejects(auth.accountAction('request-password-reset',{email:actor.email}),fault('rate_limited'));
  assert.equal(calls.length,3);
});
test('setup does not bypass subject/email verification or create a fresh admin session',async()=>{
  for(const user of [{id:actor.subject,email:actor.email,emailVerified:false},{id:'other-subject',email:actor.email,emailVerified:true}]){
    const {auth}=harness(url=>url.includes('/get-session')?Response.json({user,session:{userId:user.id,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()}}):Response.json({success:true}));
    await auth.accountAction('verify-email',{email:actor.email,otp:'123456'});
    await assert.rejects(auth.verify('fixture-session',true),fault('unauthorized'));
  }
});
test('actual HTTP account routes stay unauthenticated-only and cannot open registry routes',async()=>{
  const {auth,calls}=harness();
  const registry={db:{},clock:()=>new Date()};
  const service=controlService(registry,{},auth,'k'.repeat(43));
  service.listen(0,'127.0.0.1');await once(service,'listening');
  const endpoint='http://127.0.0.1:'+service.address().port;
  const post=(path,body,token)=>fetch(endpoint+'/admin/v1/'+path,{method:'POST',headers:{'content-type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
  try{
    for(const [action,body] of actions){
      const response=await post(action,body);assert.equal(response.status,200);
      assert.equal(response.headers.get('set-cookie'),null);assert.deepEqual(await response.json(),{ok:true});
    }
    const before=calls.length;
    let response=await post('request-verification',{email:actor.email},'session');
    assert.equal(response.status,401);await response.arrayBuffer();assert.equal(calls.length,before);
    response=await post('list',{query:'',offset:0});assert.equal(response.status,401);await response.arrayBuffer();
    response=await post('sign-up',{email:actor.email});assert.equal(response.status,401);await response.arrayBuffer();
  }finally{service.closeAllConnections();await new Promise(resolve=>service.close(resolve));}
});
