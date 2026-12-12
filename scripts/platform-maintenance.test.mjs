import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {runSchedule} from '../infra/platform-maintenance/worker.mjs';

const control='https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build/readyz';
const order='https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build/maintenance/tick';

test('scheduler uses a redirect mode supported by the deployed Workers compatibility date',async()=>{
 const sent=[];
 const result=await runSchedule(async(url,options)=>{
  // Workers without fetch_redirect_error reject this before sending any request.
  if(options.redirect==='error')throw new TypeError('Unsupported redirect mode');
  assert.equal(options.redirect,'manual');
  assert.equal(options.cache,'no-store');
  assert.ok(options.signal instanceof AbortSignal);
  sent.push({url,method:options.method});
  return Response.json({status:url===control?'ready':'synced'});
 });
 assert.deepEqual(sent,[{url:control,method:'GET'},{url:order,method:'POST'}]);
 assert.deepEqual(result,{controlReady:true,instances:[{id:'fbmn-order',synced:true}]});
});

test('native fetch rejects all redirect statuses without contacting Location',async(t)=>{
 let responseStatus=200,controlRedirect=false;
 const hits=[];
 const server=createServer((req,res)=>{
  hits.push({path:req.url,method:req.method});
  const ready=req.url==='/readyz';
  const status=ready&&!controlRedirect?200:responseStatus;
  res.writeHead(status,{'Content-Type':'application/json',...(status===200?{}:{Location:'/redirected'})});
  res.end(JSON.stringify({status:ready?'ready':'synced'}));
 });
 t.after(async()=>{
  server.closeAllConnections();
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin=`http://127.0.0.1:${server.address().port}`;
 const request=(url,options)=>{
  assert.ok(url===control||url===order);
  // Test-only transport replacement. Production targets remain fixed in the Worker.
  return fetch(origin+new URL(url).pathname,options);
 };
 assert.deepEqual(await runSchedule(request),{controlReady:true,instances:[{id:'fbmn-order',synced:true}]});
 for(const status of [301,302,303,307,308]){
  responseStatus=status;hits.length=0;
  const result=await runSchedule(request);
  assert.equal(result.controlReady,true);
  assert.equal(result.instances[0].synced,false);
  assert.deepEqual(hits,[{path:'/readyz',method:'GET'},{path:'/maintenance/tick',method:'POST'}]);
 }
 controlRedirect=true;responseStatus=302;hits.length=0;
 assert.deepEqual(await runSchedule(request),{controlReady:false,instances:[{id:'fbmn-order',synced:false}]});
 assert.deepEqual(hits,[{path:'/readyz',method:'GET'},{path:'/readyz',method:'GET'},{path:'/maintenance/tick',method:'POST'}]);
});
