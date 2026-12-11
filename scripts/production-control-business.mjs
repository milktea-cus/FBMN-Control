// Separate candidate entrypoint. The existing auth-only deploy workflow
// continues to use index.js. No environment switch can select this entrypoint.
import {createRequire} from 'node:module';
import {runtimeConfig,validatePlan,inspectRegistrySchema} from './first-schema-core.mjs';
import {controlAdmin,controlOrigin,controlAuth} from './production-control-config.mjs';
const require=createRequire(import.meta.url);
const {Registry}=require('./dist/src/registry.js');
const {Connector}=require('./dist/src/connector.js');
const {controlService}=require('./dist/src/service.js');
const {checkedOrigin,secret}=require('./dist/src/validation.js');
const schema='f94d5551748476e3079d4f23815332000de680d32a759fb73430ebb034bdaa1b';
export function businessPlan(plan){
 validatePlan(plan);
 if(plan.instance!=='fbmn-control'||plan.sha256!==schema)throw Error('control_schema_refused');
 return plan;
}
export function businessConfig(env,plan){
 businessPlan(plan);
 // Keep the Control registry credential on Control. The Resolver has only
 // the lookup key; Relay and all Firebase/relay credentials stay elsewhere.
 if((env.FBMN_CONTROL_ROLE!==undefined&&env.FBMN_CONTROL_ROLE!=='control')||
    Object.keys(env).some(k=>/^(FBMN_RELAY_|FBMN_CUSTOMER_RELAY_|FBMN_CUSTOMER_FCM_|FBMN_ADMIN_FCM_|FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS$)/.test(k))||
    (env.FBMN_CONTROL_ORIGIN!==undefined&&env.FBMN_CONTROL_ORIGIN!==controlOrigin)||
    (env.FBMN_CONTROL_NEON_AUTH_URL!==undefined&&env.FBMN_CONTROL_NEON_AUTH_URL!==controlAuth))throw Error('control_role_refused');
 const config=runtimeConfig(env,plan);
 const admin=controlAdmin(env);
 const linkOrigin=checkedOrigin(env.FBMN_LINK_ORIGIN);
 if([controlOrigin,new URL(controlAuth).origin,
     'https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build','https://fbmn-order.pages.dev'].includes(linkOrigin))throw Error('link_origin_refused');
 const resolverKey=secret(env.FBMN_RESOLVER_LOOKUP_KEY);
 return {config,admin,linkOrigin,resolverKey};
}
export async function verifyBusinessSchema(client,plan){
 businessPlan(plan);
 const read=await client.transaction('read');
 try{await inspectRegistrySchema(read,plan);await read.commit();}
 finally{read.close();}
}
export function businessServer(db,plan,admin,linkOrigin,resolverKey){
 businessPlan(plan);
 const proof={status:'ready',instance:plan.instance,sourceSha:plan.sourceSha,schemaSha256:plan.sha256,businessEnabled:true,authEnabled:true};
 const server=controlService(new Registry(db,checkedOrigin(linkOrigin)),new Connector(db),admin,secret(resolverKey),proof);
 return {server,proof};
}
