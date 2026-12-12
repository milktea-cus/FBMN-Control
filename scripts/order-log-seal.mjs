// Incident-only transport for the original log of one already-owned recovery.
// No plaintext log, runtime environment, or private key is written to disk.
import {createCipheriv,publicEncrypt,randomBytes,constants} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
export const incidentVersion='cpv_z4rswcn4gdflevlun9co2mzt';
const expires=Date.parse('2026-12-13T07:00:00Z');
const recipient=`-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAy7Z5P+YwPePsun2ZhXPi
4h2sQcBVt0Y6y+PslMwYTncuiEX5iUNffB+Ub2mooZKsk5Q5PeXg9PQq8p14MLCk
Tiu50E0wiWH6fMCGAVjo3tQzI2U0jUxDNe9lx5yRyMw0Ul5GY/oWrqrlhz7em50D
JozxnPyYYgExi4MUADktTQoOZDSKJo1RUmSb+ZppFmYk7RTQICnMHpv8KsuNOTH7
C+nHu5mL7US9DMnHrZTN3zmpjwLLx1E3S7XxzwMdiZyK944QTevNeR8gnOPaKapP
YY1HMci5BC2yt8nsUfe+QpE47dzubaa8bxZzAL5iKjyGieiMGxK9B8KUse8s8BZa
CL6kFblt2TjsFis8n51RqFROlBY22v0S7oclxLKUnnj0sF88nz3dFUySqNOcgV6o
4v1Lh9mx+9JCSpTwDz6ARw4uFaqSx2KR5g6jrBySwSMX46ylCLQgCUgugalvp1u3
KS1AqXTxcfnS4zkCcRmYJuiZnnyU/OgpZzT9fWR+qpsVAgMBAAE=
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
