import {createRequire} from 'node:module';
import {runtimeConfig,validatePlan,inspectRegistrySchema} from './first-schema-core.mjs';
const require=createRequire(import.meta.url);
const {AdminAuth}=require('./dist/src/admin-auth.js');
const {commissioningServer}=require('./dist/src/commissioning.js');
const {checkedOrigin}=require('./dist/src/validation.js');
// These are independently verified public origins, not credentials.
export const controlOrigin='https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build';
export const controlAuth='https://ep-mute-wave-bi3kijy9.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth';
export function controlAdmin(env){
  const raw=env.FBMN_CONTROL_SUPER_ADMINS_JSON;
  if(typeof raw!=='string'||raw.length<1||raw.length>4096)throw Error('admin_config_required');
  const allowed=JSON.parse(raw);
  // Initial platform commissioning has exactly one explicitly provisioned admin.
  if(!Array.isArray(allowed)||allowed.length!==1||typeof allowed[0]?.subject!=='string'||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(allowed[0].subject))throw Error('admin_config_required');
  return new AdminAuth(controlAuth,controlOrigin,allowed);
}

// Both the business entrypoint and the auth-only recovery entrypoint verify
// the same independently observed schema. Neither path performs DDL or seed.
const schema='f94d5551748476e3079d4f23815332000de680d32a759fb73430ebb034bdaa1b';
export function controlPlan(plan){
 validatePlan(plan);
 if(plan.instance!=='fbmn-control'||plan.sha256!==schema)throw Error('control_schema_refused');
 return plan;
}
export async function verifyControlSchema(client,plan){
 controlPlan(plan);
 const read=await client.transaction('read');
 try{await inspectRegistrySchema(read,plan);await read.commit();}
 finally{read.close();}
}
export function controlRuntimeConfig(env,plan){
 controlPlan(plan);
 if((env.FBMN_CONTROL_ROLE!==undefined&&env.FBMN_CONTROL_ROLE!=='control')||
    Object.keys(env).some(k=>/^(FBMN_RELAY_|FBMN_CUSTOMER_RELAY_|FBMN_CUSTOMER_FCM_|FBMN_ADMIN_FCM_|FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS$)/.test(k))||
    (env.FBMN_CONTROL_ORIGIN!==undefined&&env.FBMN_CONTROL_ORIGIN!==controlOrigin)||
    (env.FBMN_CONTROL_NEON_AUTH_URL!==undefined&&env.FBMN_CONTROL_NEON_AUTH_URL!==controlAuth))throw Error('control_role_refused');
 return {config:runtimeConfig(env,plan),admin:controlAdmin(env)};
}
export function controlLinkOrigin(env){
 const linkOrigin=checkedOrigin(env.FBMN_LINK_ORIGIN);
 if([controlOrigin,new URL(controlAuth).origin,
     'https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build','https://fbmn-order.pages.dev'].includes(linkOrigin))throw Error('link_origin_refused');
 return linkOrigin;
}
// No resolver lookup key is needed to read a populated registry. Its public
// link origin is retained across a forward recovery to avoid incorrect QR URLs.
export function readonlyControlConfig(env,plan){
 return {...controlRuntimeConfig(env,plan),linkOrigin:env.FBMN_LINK_ORIGIN===undefined?undefined:controlLinkOrigin(env)};
}
export function readonlyControlServer(db,plan,admin,linkOrigin){
 controlPlan(plan);
 const proof={status:'ready',instance:plan.instance,sourceSha:plan.sourceSha,schemaSha256:plan.sha256,businessEnabled:false,authEnabled:true};
 return {...commissioningServer(db,proof,admin,linkOrigin),proof};
}
