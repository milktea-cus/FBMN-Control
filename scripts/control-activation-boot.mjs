// Only the independently checked production role proof can select this entrypoint.
import {createHash,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {verifyDirectoryProof} from './resolver-directory-proof.mjs';
export const resolverOrigin='https://cfa7z25cak13yhu4ooruzsdw.sin.prisma.build';
export function verifyActivation(p,env){
 if(!p||!['digest,mode,salt,sourceSha','digest,directoryProof,mode,salt,sourceSha'].includes(Object.keys(p).sort().join(','))||!['recovery','business'].includes(p.mode)||
 !/^[a-f0-9]{40}$/.test(p.sourceSha??'')||!/^[a-f0-9]{64}$/.test(p.salt??'')||!/^[a-f0-9]{64}$/.test(p.digest??'')||
 env.FBMN_LINK_ORIGIN!==resolverOrigin||! /^[A-Za-z0-9_-]{43}$/.test(env.FBMN_RESOLVER_LOOKUP_KEY??'')||
 Buffer.from(env.FBMN_RESOLVER_LOOKUP_KEY,'base64url').toString('base64url')!==env.FBMN_RESOLVER_LOOKUP_KEY)
 throw Error('control_activation_config');
 const actual=createHash('sha256').update(JSON.stringify({role:'fbmn-resolver',salt:p.salt,entries:[['FBMN_RESOLVER_LOOKUP_KEY',env.FBMN_RESOLVER_LOOKUP_KEY]]})).digest();
 if(!timingSafeEqual(actual,Buffer.from(p.digest,'hex')))throw Error('control_activation_config');
 if(p.mode==='business')verifyDirectoryProof(p.directoryProof,env,'writer');
 else if(p.directoryProof!==undefined)throw Error('control_activation_config');
 return p.mode;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const p=JSON.parse(readFileSync(new URL('./control-activation.json',import.meta.url),'utf8'));
  const plan=JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8'));
  if(plan.instance!=='fbmn-control'||plan.sourceSha!==p.sourceSha)throw Error();
  const mode=verifyActivation(p,process.env);
  await import(new URL(mode==='business'?'./production-control-business-boot.mjs':'./index.mjs',import.meta.url).href);
 }catch{console.error('FBMN_CONTROL_ACTIVATION_REFUSED');process.exitCode=1;}
}
