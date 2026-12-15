// Resolver artifact contains only the public lookup server and its validators.
// The stable Control API is independently pinned, not supplied by a request.
import {createRequire} from 'node:module';
import {directoryConfig} from './directory-config.mjs';
const require=createRequire(import.meta.url);
const {secret}=require('./validation.js');
export const controlOrigin='https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build';
export function resolverConfig(env){
 if(Object.keys(env).some(k=>/^(DATABASE_URL$|TURSO_|FBMN_RELAY_|FBMN_CUSTOMER_RELAY_|FBMN_CONTROL_SUPER_ADMINS_JSON$|FBMN_CONTROL_NEON_AUTH_URL$|FBMN_CUSTOMER_FCM_|FBMN_ADMIN_FCM_|FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS$)/.test(k))||
    (env.FBMN_CONTROL_ROLE!==undefined&&env.FBMN_CONTROL_ROLE!=='resolver')||
    (env.FBMN_CONTROL_ORIGIN!==undefined&&env.FBMN_CONTROL_ORIGIN!==controlOrigin))throw Error('resolver_role_refused');
 const playSigner=env.FBMN_CUSTOMER_PLAY_SIGNER_SHA256;
 if(playSigner!==undefined&&!/^[a-f0-9]{64}$/.test(playSigner))throw Error('play_signer_refused');
 const directory=directoryConfig(env);
 return {origin:controlOrigin,key:secret(env.FBMN_RESOLVER_LOOKUP_KEY),...(playSigner?{playSigner}:{}),...(directory?{directory}:{})};
}
