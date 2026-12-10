import {appendFileSync, readFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

export const workspace = 'www1zvqhcflbnjgrtfvr7yrz';
const controlId = 'efbzvt9xba8c7om7od49smet';
const fail = code => { throw new Error(code); };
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
  const keys = [kind, 'items', 'data', 'result'];
  function find(value, depth = 0) {
    if (Array.isArray(value)) return value;
    if (!value || typeof value !== 'object' || depth > 4) return undefined;
    for (const key of keys) {
      if (Object.hasOwn(value, key)) { const found = find(value[key], depth + 1); if (found) return found; }
    }
  }
  const result = find(raw);
  if (!result || result.length > 1000) fail('invalid_inventory_shape');
  return result;
}
export function targets(raw) {
  const all = rows(raw, 'projects');
  return ['fbmn-order', 'fbmn-control'].map(name => {
    const selected = all.filter(p => p?.name === name);
    if (selected.length !== 1 || !/^[a-z0-9]{16,40}$/.test(selected[0].id ?? '')) fail('project_missing_or_ambiguous');
    const id = selected[0].id;
    if (name === 'fbmn-control' && id !== controlId) fail('control_project_mismatch');
    return {name, id};
  });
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
    for (const key of ['url', 'publicUrl']) {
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
async function json(url, init, request) {
  const response = await request(url, {...init, redirect:'error', signal:AbortSignal.timeout(15000)});
  if (!response.ok) fail('provider_auth_failed');
  const text = await response.text();
  if (text.length > 65536) fail('provider_auth_invalid');
  try { return JSON.parse(text); } catch { fail('provider_auth_invalid'); }
}
export async function credential(env, request = fetch) {
  context(env);
  let url;
  try { url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL); } catch { fail('oidc_unavailable'); }
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.actions.githubusercontent.com') ||
      url.username || url.password || url.port || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) fail('oidc_unavailable');
  url.searchParams.set('audience', 'prisma-cloud');
  const oidc = await json(url.toString(), {headers:{Authorization:'Bearer ' + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}}, request);
  if (typeof oidc.value !== 'string' || !/^[A-Za-z0-9._-]+$/.test(oidc.value)) fail('oidc_invalid');
  const result = await json('https://api.prisma.io/v1/auth/github-actions/token', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({token:oidc.value})
  }, request);
  if (result?.data?.workspaceId !== workspace || typeof result?.data?.value !== 'string' ||
      !/^[A-Za-z0-9._~-]{20,8192}$/.test(result.data.value)) fail('workspace_or_credential_mismatch');
  return result.data.value;
}
export function commands(id) {
  if (!/^[a-z0-9]{16,40}$/.test(id)) fail('invalid_project');
  return {
    branches:['branch','list','--project',id,'--json'],
    services:['service','list','--project',id,'--branch','main','--json'],
    productionVariables:['project','env','list','--project',id,'--role','production','--json'],
    previewVariables:['project','env','list','--project',id,'--role','preview','--json'],
  };
}
export async function main(env) {
  const token = await credential(env);
  const dir = mkdtempSync(join(tmpdir(), 'fbmn-prisma-read-'));
  try {
    mkdirSync(join(dir, 'home'));
    const cli = resolve(env.RUNNER_TEMP, 'fbmn-prisma-cli/node_modules/prisma/build/index.js');
    const childEnv = {PATH:env.PATH, HOME:join(dir,'home'), TMPDIR:dir, CI:'true', NO_COLOR:'1',
      PRISMA_SERVICE_TOKEN:token, PRISMA_WORKSPACE_ID:workspace};
    function read(args) {
      const r = spawnSync('bun', [cli, ...args], {cwd:dir, env:childEnv, encoding:'utf8', timeout:90000, maxBuffer:4*1024*1024});
      if (r.status !== 0) fail('cli_read_failed');
      try { return JSON.parse(r.stdout); } catch { fail('cli_json_invalid'); }
    }
    const projects = targets(read(['project','list','--json']));
    const report = {schemaVersion:1, workspaceId:workspace, sourceSha:env.GITHUB_SHA,
      productionAuthorized:false, projects:[]};
    let incomplete = false;
    for (const project of projects) {
      const item = {...project, queries:{}};
      for (const [name, args] of Object.entries(commands(project.id))) {
        try { item.queries[name] = {ok:true, items:publicRows(read(args), name.endsWith('Variables')?'variables':name)}; }
        catch { item.queries[name] = {ok:false, code:'inspection_incomplete'}; incomplete = true; }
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
  main(process.env).catch(() => { console.error('FBMN Prisma inspection incomplete; no credential or raw provider error was logged.'); process.exitCode=1; });
}
