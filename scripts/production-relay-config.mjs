import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {secret,digest}=require('./validation.js');
const {customerSender}=require('./fcm.js');
export function relayConfig(env){
 // Independently configured Relay production database. The dedicated name
 // and canonical Turso origin exclude Control, Order, local files and legacy
 // targets. Provider identity and token scope still require live verification.
 const url=env.FBMN_RELAY_DB_URL,authToken=env.FBMN_RELAY_DB_AUTH_TOKEN;
 if(Object.keys(env).some(k=>/^(DATABASE_URL$|TURSO_|FBMN_CONTROL_(?!ROLE$)|FBMN_RESOLVER_|FBMN_LINK_ORIGIN$|FBMN_ADMIN_|FBMN_CUSTOMER_RELAY_|NEON_AUTH_|RESEND_API_KEY$|FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS$)/.test(k))||
    (env.FBMN_CONTROL_ROLE!==undefined&&env.FBMN_CONTROL_ROLE!=='relay')||
    typeof url!=='string'||!/^libsql:\/\/fbmn-relay(?:-[a-z0-9]+)*\.aws-ap-southeast-1\.turso\.io$/.test(url)||
    typeof authToken!=='string'||!authToken||authToken!==authToken.trim())throw Error('relay_role_refused');
 const key=secret(env.FBMN_RELAY_WRAP_KEY);
 const raw=env.FBMN_RELAY_SCOPES_JSON,account=env.FBMN_CUSTOMER_FCM_SERVICE_ACCOUNT;
 if(typeof raw!=='string'||raw.length>200000||typeof account!=='string'||account.length>16384||key===authToken)throw Error('relay_config_refused');
 const scopes=JSON.parse(raw);
 if(!Array.isArray(scopes)||!scopes.length||scopes.some(x=>x?.credentialHash===digest(key)))throw Error('relay_scope_refused');
 return {url,authToken,scopes,wrapKey:Buffer.from(key,'base64url'),sender:customerSender(JSON.parse(account),'fbmn-order')};
}
