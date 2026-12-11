import {createClient} from '@libsql/client/web';
import {relayConfig} from './config.mjs';
import {ensureRelaySchema,relayRuntime,startDrainer} from './runtime.mjs';
async function main(){
 const config=relayConfig(process.env),client=createClient({url:config.url,authToken:config.authToken});
 try{
  // Validate scopes/FCM config before any schema mutation.
  const runtime=relayRuntime(client,config);
  await ensureRelaySchema(client);await runtime.ready();
  const server=runtime.server;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(8080,'0.0.0.0',resolve);});
  let lastError=0;
  const drain=startDrainer(runtime.relay,{onError:()=>{if(Date.now()-lastError>60000){lastError=Date.now();console.error('FBMN_RELAY_DRAIN_RETRY');}}});
  let stopping=false;
  const stop=async(code=0)=>{
   if(stopping)return;stopping=true;
   const deadline=setTimeout(()=>process.exit(1),30000);deadline.unref();
   await Promise.all([drain.stop(),new Promise(resolve=>server.close(resolve))]);
   client.close();clearTimeout(deadline);process.exit(code);
  };
  server.on('error',()=>{void stop(1);});
  process.once('SIGTERM',()=>{void stop();});process.once('SIGINT',()=>{void stop();});
  console.log('FBMN_RELAY_READY');
 }catch(e){client.close();throw e;}
}
main().catch(()=>{console.error('FBMN_RELAY_REFUSED');process.exit(1);});
