import {appendFileSync, readFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

export const workspace = 'www1zvqhcflbnjgrtfvr7yrz';
const controlId = 'efbzvt9xba8c7om7od49smet';
const codes = new Set(['untrusted_context','provider_read_failed','invalid_inventory_shape',
  'project_missing_or_ambiguous','control_project_mismatch','invalid_inventory_row','invalid_variable_name',
  'provider_auth_failed','provider_auth_invalid','provider_network_failed','oidc_unavailable','oidc_invalid',
  'workspace_or_credential_mismatch','workspace_id_missing','workspace_id_invalid','invalid_project','cli_read_failed','cli_json_invalid','inspection_incomplete']);
const phases = new Set(['inspection','github_oidc','prisma_exchange','prisma_workspace','prisma_credential',
  'projects','branches','services','productionVariables','previewVariables']);
class InspectionError extends Error {
  constructor(code, phase, status) {
    super(codes.has(code) ? code : 'internal_error');
    this.code = codes.has(code) ? code : 'internal_error';
    this.phase = phases.has(phase) ? phase : 'inspection';
    if (Number.isInteger(status) && status >= 100 && status <= 599) this.httpStatus = status;
  }
}
const fail = (code, phase = 'inspection', status) => { throw new InspectionError(code, phase, status); };
export function diagnostic(error) {
  if (!(error instanceof InspectionError)) return {code:'internal_error', phase:'inspection'};
  return {code:error.code, phase:error.phase, ...(error.httpStatus ? {httpStatus:error.httpStatus} : {})};
}
export function cliResult(result, phase) {
  if (result.status !== 0) fail('cli_read_failed', phase);
  // Prisma 8's --json emits an NDJSON stream ending with exactly one
  // result frame. See cli-engine/src/events.ts and execution/settlement.ts.
  // Never return/log progress frames, diagnostics or raw provider errors.
  let frames;
  try {
    const lines = result.stdout.trim().split(/\r?\n/);
    if (lines.length > 4096) fail('cli_json_invalid', phase);
    frames = lines.map(line => JSON.parse(line));
  } catch { fail('cli_json_invalid', phase); }
  if (frames.some(frame => !frame || typeof frame !== 'object' || Array.isArray(frame) ||
      typeof frame.kind !== 'string')) fail('cli_json_invalid', phase);
  const frame = frames.at(-1);
  if (frame.kind !== 'result' || frames.slice(0,-1).some(f => f.kind === 'result'))
    fail('cli_json_invalid', phase);
  const envelope = frame.envelope;
  if (envelope?.ok !== true || envelope.exitCode !== 0) fail('provider_read_failed', phase);
  if (typeof frame.commandId !== 'string' || frame.commandId !== envelope.commandId ||
      frames.some(f => f.commandId !== frame.commandId) ||
      !envelope.result || typeof envelope.result !== 'object' || Array.isArray(envelope.result))
    fail('cli_json_invalid', phase);
  return {ok:true, result:envelope.result};
}
const scalar = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_. -]{0,127}$/.test(value) ? value : undefined;
export function context(env, event) {
  if (env.GITHUB_REPOSITORY !== 'milktea-cus/FBMN-Control' || env.GITHUB_REPOSITORY_ID !== '1489891113' ||
      env.GITHUB_REPOSITORY_OWNER_ID !== '301684921' || env.GITHUB_ACTOR_ID !== '301684921' ||
      !['workflow_dispatch','issue_comment'].includes(env.GITHUB_EVENT_NAME) || env.GITHUB_REF !== 'refs/heads/main' ||
      env.GITHUB_HEAD_REF || !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '') || env.PRISMA_SERVICE_TOKEN) fail('untrusted_context');
  if (env.GITHUB_EVENT_NAME === 'issue_comment') {
    const e = event ?? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    if (e.action !== 'created' || e.comment?.body !== '/inspect fbmn providers ' + env.GITHUB_SHA ||
        e.repository?.id !== 1489891113 || e.repository?.full_name !== env.GITHUB_REPOSITORY ||
        e.repository?.default_branch !== 'main' ||
        [e.sender,e.comment?.user].some(u => u?.id !== 301684921 || u?.type !== 'User')) fail('untrusted_context');
  }
}
export function rows(raw, kind) {
  if (raw?.ok !== true) fail('provider_read_failed');
  // Pinned v8 presenters use items for projects, branches/services for
  // those lists, and variables (not the display items) for env metadata.
  const field = {projects:'items',branches:'branches',services:'services',variables:'variables'}[kind];
  const result = field && raw.result?.[field];
  if (!Array.isArray(result) || result.length > 1000) fail('invalid_inventory_shape');
  return result;
}
// Prisma CLI 8's pinned upstream workspace-id.ts strips exactly one wksp_
// prefix when comparing credential and management API identities.
function workspaceIdentity(value) {
  if (value === undefined || value === null || value === '') fail('workspace_id_missing','prisma_workspace');
  if (typeof value !== 'string' || !/^(?:wksp_)?[a-z0-9]{16,40}$/.test(value))
    fail('workspace_id_invalid','prisma_workspace');
  return value.replace(/^wksp_/, '');
}
const projectIdentity = value => typeof value === 'string' && /^(?:proj_)?[a-z0-9]{16,40}$/.test(value);
export function targets(raw) {
  const all = rows(raw, 'projects');
  const selectedProjects = ['fbmn-order', 'fbmn-control'].map(name => {
    // serializeList converts the presenter's label to the wire name.
    const selected = all.filter(p => p?.name === name);
    if (selected.length !== 1 || !projectIdentity(selected[0].id)) fail('project_missing_or_ambiguous');
    const id = selected[0].id;
    if (name === 'fbmn-control' && id.replace(/^proj_/, '') !== controlId) fail('control_project_mismatch');
    return {name, id};
  });
  if (selectedProjects[0].id.replace(/^proj_/, '') === selectedProjects[1].id.replace(/^proj_/, ''))
    fail('project_missing_or_ambiguous');
  return selectedProjects;
}
export function publicRows(raw, kind) {
  return rows(raw, kind).map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail('invalid_inventory_row');
    if (kind === 'variables') {
      const name = row.name ?? row.key;
      if (!/^[A-Z][A-Z0-9_]{0,99}$/.test(name ?? '')) fail('invalid_variable_name');
      return {name};
    }
    const result = {};
    for (const key of ['id', 'name', 'projectId', 'branchId', 'role', 'status']) {
      const value = scalar(row[key]); if (value !== undefined) result[key] = value;
    }
    for (const key of ['url', 'publicUrl', 'liveUrl']) {
      if (typeof row[key] !== 'string') continue;
      try {
        const u = new URL(row[key]);
        if (u.protocol === 'https:' && !u.username && !u.password && !u.port && !u.search && !u.hash &&
            (u.pathname === '' || u.pathname === '/') && /^[a-z0-9.-]+$/.test(u.hostname)) result.origin = u.origin;
      } catch { /* Unsafe or non-origin values are not reported. */ }
    }
    return result;
  });
}
async function json(url, init, request, phase) {
  let response;
  try { response = await request(url, {...init, redirect:'error', signal:AbortSignal.timeout(15000)}); }
  catch { fail('provider_network_failed', phase); }
  if (!response.ok) {
    await response.body?.cancel().catch(()=>{});
    fail('provider_auth_failed', phase, response.status);
  }
  // Bound the read itself, not only the final allocated string. Never print
  // an authentication body, redirect destination or network exception.
  const reader = response.body?.getReader();
  if (!reader) fail('provider_auth_invalid', phase);
  const chunks = []; let size = 0;
  try {
    while (true) {
      const item = await reader.read(); if (item.done) break;
      size += item.value.byteLength;
      if (size > 65536) fail('provider_auth_invalid', phase);
      chunks.push(item.value);
    }
  } catch (error) {
    if (error instanceof InspectionError) throw error;
    fail('provider_network_failed', phase);
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { fail('provider_auth_invalid', phase); }
}
export async function credential(env, request = fetch) {
  context(env);
  let url;
  try { url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL); } catch { fail('oidc_unavailable'); }
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.actions.githubusercontent.com') ||
      url.username || url.password || url.port || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) fail('oidc_unavailable');
  url.searchParams.set('audience', 'prisma-cloud');
  const oidc = await json(url.toString(), {headers:{Authorization:'Bearer ' + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}}, request, 'github_oidc');
  if (typeof oidc?.value !== 'string' || !/^[A-Za-z0-9._-]+$/.test(oidc.value)) fail('oidc_invalid','github_oidc');
  const result = await json('https://api.prisma.io/v1/auth/github-actions/token', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({token:oidc.value})
  }, request, 'prisma_exchange');
  if (workspaceIdentity(result?.data?.workspaceId) !== workspaceIdentity(workspace)) fail('workspace_or_credential_mismatch','prisma_workspace');
  if (typeof result?.data?.value !== 'string' || !/^[A-Za-z0-9._~-]{20,8192}$/.test(result.data.value))
    fail('workspace_or_credential_mismatch','prisma_credential');
  return result.data.value;
}
export function commands(id) {
  if (!projectIdentity(id)) fail('invalid_project');
  return {
    branches:['branch','list','--project',id,'--json'],
    services:['service','list','--project',id,'--branch','main','--json'],
    productionVariables:['project','env','list','--project',id,'--role','production','--json'],
    previewVariables:['project','env','list','--project',id,'--role','preview','--json'],
  };
}
export function platformCliPath(temp) {
  return resolve(temp, 'fbmn-prisma-cli/node_modules/prisma/dist/prisma.js');
}
export async function main(env) {
  const token = await credential(env);
  const dir = mkdtempSync(join(tmpdir(), 'fbmn-prisma-read-'));
  try {
    mkdirSync(join(dir, 'home'));
    const cli = platformCliPath(env.RUNNER_TEMP);
    const childEnv = {PATH:env.PATH, HOME:join(dir,'home'), TMPDIR:dir, CI:'true', NO_COLOR:'1',
      PRISMA_SERVICE_TOKEN:token, PRISMA_WORKSPACE_ID:workspace};
    function read(args, phase) {
      const r = spawnSync('bun', [cli, ...args], {cwd:dir, env:childEnv, encoding:'utf8', timeout:90000, maxBuffer:4*1024*1024});
      return cliResult(r, phase);
    }
    const projects = targets(read(['project','list','--json'], 'projects'));
    const report = {schemaVersion:1, workspaceId:workspace, sourceSha:env.GITHUB_SHA,
      productionAuthorized:false, projects:[]};
    let incomplete = false;
    for (const project of projects) {
      const item = {...project, queries:{}};
      for (const [name, args] of Object.entries(commands(project.id))) {
        try { item.queries[name] = {ok:true, items:publicRows(read(args, name), name.endsWith('Variables')?'variables':name)}; }
        catch (error) { item.queries[name] = {ok:false, ...diagnostic(error)}; incomplete = true; }
      }
      report.projects.push(item);
    }
    const output = JSON.stringify(report, null, 2);
    console.log(output);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY,
      '# FBMN provider inventory (read only)\n\nNo deployment or database mutation. Variable names only; credential values omitted.\n\n```json\n'+output+'\n```\n');
    if (incomplete) fail('inspection_incomplete');
  } finally { rmSync(dir, {recursive:true, force:true}); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.env).catch(error => {
    console.error('FBMN Prisma inspection incomplete: ' + JSON.stringify(diagnostic(error)));
    process.exitCode=1;
  });
}
