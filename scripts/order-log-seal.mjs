// Incident-only transport for the original log of one already-owned recovery.
// No plaintext log, runtime environment, or private key is written to disk.
import {createCipheriv,publicEncrypt,randomBytes,constants} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
export const incidentVersion='cpv_z4rswcn4gdflevlun9co2mzt';
const expires=Date.parse('2026-12-13T07:00:00Z');
const recipient=`-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAufWCcnYXkUFN7Y+wFV/+
INX1A2Eh8sPuRxH98si5jFvYIkZpsXR7QAq7oF1/3+9x+mvS6UJCson/sVZmuUf+
fTKEVyRynhMkKLwe0p9ll2Umj96YyctbEgrPZQVHBeC2EXRpqi6O2IUJpBLOQvJg
kdN3jhmfeL6NB2M/efpoJD5DXbYoIEDZ2OW0KkHUj15Jsx2B3Wr1IxcfY2SrUto8
3rAJJj3QokqaYSZKmkisTFUk9UY0GWfDKh6gfM5ueKxbtoPy3Op8H+CKMS1HAzso
ZgypjEBLH8fUp6fWjK8PmwK6H0d8b5EEdg+GgngpcFYbWvFO9Kgi022aXnH3Stl+
LKrjaWmG6sW4OzCzAfNRnvecy3KZcGgwu01wdl6hanUKB8CSp/Fl2ZofhlEpzvO9
nIj1JZn8gKMJxv+hbc93tVb67YamXI/3hdicj34/avuPt91WuZ+gHvOyycVt1DCX
6cAH9cwZ0lEQdZK9Wr+HRnXZOuuo8eJvEFU9CHKacNa7AgMBAAE=
-----END PUBLIC KEY-----`;
const need=ok=>{if(!ok)throw Error('order_diagnostic_refused');};
export function sealOrderLog(raw,metadata,key=recipient){
 need(typeof raw==='string'&&Buffer.byteLength(raw)<=262148);
 need(metadata&&Object.keys(metadata).sort().join(',')==='runId,sourceSha,truncated,version'&&
  metadata.version===incidentVersion&&/^[0-9]{1,20}$/.test(metadata.runId)&&
  /^[a-f0-9]{40}$/.test(metadata.sourceSha)&&typeof metadata.truncated==='boolean');
 const header={schema:1,algorithm:'RSA-OAEP-SHA256/AES-256-GCM',...metadata};
 const aad=Buffer.from(JSON.stringify(header)),secret=randomBytes(32),iv=randomBytes(12);
 try{
  const cipher=createCipheriv('aes-256-gcm',secret,iv);cipher.setAAD(aad);
  const ciphertext=Buffer.concat([cipher.update(raw,'utf8'),cipher.final()]);
  const wrappedKey=publicEncrypt({key,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},secret);
  return {header,iv:iv.toString('base64'),wrappedKey:wrappedKey.toString('base64'),
   tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64')};
 }finally{secret.fill(0);}
}
export function captureOrderLog(id,raw,truncated,env=process.env,now=Date.now()){
 if(env.FBMN_ORDER_CAPTURE_LOG!=='1'||id!==incidentVersion||now>expires)return false;
 need(env.GITHUB_REPOSITORY==='milktea-cus/FBMN-Control'&&env.GITHUB_REPOSITORY_ID==='1489891113'&&
  env.GITHUB_ACTOR_ID==='301684921'&&env.GITHUB_REF==='refs/heads/main'&&
  env.GITHUB_EVENT_NAME==='issue_comment'&&env.GITHUB_RUN_ATTEMPT==='1');
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
 const policy=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-policy.json'),'utf8'));
 const order=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-order-handoff-policy.json'),'utf8'));
 need(event.comment?.body==='/prepare fbmn order '+env.GITHUB_SHA&&event.issue?.number===1&&
  event.issue.state==='closed'&&event.issue.pull_request?.url==='https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1'&&
  policy.operation==='order-handoff'&&policy.sourceSha===env.GITHUB_SHA&&
  order.controlSha===env.GITHUB_SHA&&order.orderSha==='e48f34c9836a901dba5198618b5044acd2387355');
 const sealed=sealOrderLog(raw,{version:id,runId:env.GITHUB_RUN_ID,sourceSha:env.GITHUB_SHA,truncated});
 writeFileSync(join(env.RUNNER_TEMP,'fbmn-order-diagnostic.json'),JSON.stringify(sealed),{mode:0o600,flag:'wx'});
 return true;
}
