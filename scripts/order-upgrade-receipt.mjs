// Shared exact activation and maintenance receipt contract.
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
const p=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
export const activation=Object.freeze({sourceSha:p.sourceSha,recovery:'cpv_t07avf9o7aurxg5xnyhmlq7d',business:'cpv_cdlekxuoe0i0bpivj0f5bp44'});
const need=(v,code)=>{if(!v)throw Error(code);};
const version=v=>typeof v==='string'&&/^cpv_[a-z0-9]+$/.test(v);
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
export function verifyActivationReceipt(raw){
 need(isDeepStrictEqual(raw,activation),'upgrade_activation_receipt');
}
export function upgradeReceipt(raw,sourceSha){
 need(sha(sourceSha)&&sourceSha!==activation.sourceSha,'upgrade_source');
 if(raw===null)return {schemaVersion:1,sourceSha,predecessor:activation.business,candidate:null};
 need(raw&&Object.keys(raw).sort().join(',')==='candidate,predecessor,schemaVersion,sourceSha'&&
  raw.schemaVersion===1&&raw.sourceSha===sourceSha&&raw.predecessor===activation.business&&
  version(raw.candidate)&&![p.oldId,activation.recovery,activation.business].includes(raw.candidate),'upgrade_receipt');
 return raw;
}
export function verifyUpgradeHistory(history,live,record){
 need(Array.isArray(history)&&history.length<=1000&&history.every(v=>v&&version(v.id)&&
  (v.serviceId===undefined||v.serviceId===p.serviceId)&&typeof v.status==='string')&&
  new Set(history.map(x=>x.id)).size===history.length,'upgrade_history');
 const known=[record.predecessor,record.candidate].filter(Boolean),active=history.filter(v=>v.status!=='stopped');
 need(known.includes(live)&&active.some(v=>v.id===live)&&active.every(v=>known.includes(v.id))&&
  [p.oldId,activation.recovery].every(id=>history.some(v=>v.id===id&&v.status==='stopped')),'upgrade_history');
}

export async function retainUpgradeCandidate(record,exists,id,{read,write,cleanup,emit=()=>{}}){
 // ID has already been validated against the exact deploy SDK result.
 const next=upgradeReceipt({...record,candidate:id},record.sourceSha);
 need(record.candidate===null,'upgrade_receipt_changed');
 emit(id);
 const unchanged=v=>v.exists===exists&&isDeepStrictEqual(v.record,record);
 const before=await read();
 need(unchanged(before),'upgrade_receipt_changed');
 // A failed write may actually have committed. Always verify readback.
 try{await write(next,exists);}catch{}
 const after=await read();
 if(after.exists&&isDeepStrictEqual(after.record,next))return {exists:true,record:next};
 // Never stop a candidate if receipt ownership is ambiguous or another
 // record was written. Cleanup is restricted to this known SDK-returned
 // candidate, while original receipt and live predecessor are unchanged.
 need(unchanged(after),'upgrade_receipt_changed');
 await cleanup(next);
 throw Error('upgrade_receipt_write');
}
