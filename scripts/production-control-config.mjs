import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {AdminAuth}=require('./dist/src/admin-auth.js');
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
