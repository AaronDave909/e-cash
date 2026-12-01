#!/usr/bin/env node
// Keeps the Datadog workflows listed in datadog/workflows.json in sync with their JSON files in git.
//   node scripts/workflows.mjs pull [name]   # live workflow -> file (after editing in the UI)
//   node scripts/workflows.mjs diff [name]   # file vs live, exits 1 on drift
//   node scripts/workflows.mjs push [name]   # file -> live (creates the workflow when its id is empty)
//   node scripts/workflows.mjs deploy <ref>  # pushes only files changed since <ref>, refusing to overwrite
//                                            # a workflow that was edited in Datadog after <ref>
// pull and diff without a name skip workflows that have no id yet.
// Reads DD_API_KEY, DD_APP_KEY and DD_SITE from the environment or .env. Org-specific IDs live in the
// file as ${VAR} tokens for the names in the manifest's "vars" list, and are filled in from the environment.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MANIFEST = 'datadog/workflows.json';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
try { process.loadEnvFile(); } catch {}

function fail(message) {
  console.error(`FAIL ${message}`);
  process.exit(1);
}

const [command, arg] = process.argv.slice(2);
if (!['pull', 'diff', 'push', 'deploy'].includes(command) || (command === 'deploy' && !arg)) {
  fail('usage: node scripts/workflows.mjs pull|diff|push [name] | deploy <git-ref>');
}
const only = command === 'deploy' ? undefined : arg;

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
const names = only ? [only] : Object.keys(manifest.workflows);
for (const name of names) if (!manifest.workflows[name]) fail(`${name} is not in ${MANIFEST}`);

const { DD_API_KEY, DD_APP_KEY } = process.env;
const DD_SITE = process.env.DD_SITE || 'datadoghq.com';
if (!DD_API_KEY || !DD_APP_KEY) fail('set DD_API_KEY and DD_APP_KEY (the app key needs workflows_read and workflows_write)');

async function api(method, path, body) {
  const res = await fetch(`https://api.${DD_SITE}/api/v2/workflows${path}`, {
    method,
    headers: { 'DD-API-KEY': DD_API_KEY, 'DD-APPLICATION-KEY': DD_APP_KEY, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) fail(`${method} /api/v2/workflows${path} returned ${res.status}: ${text}`);
  return JSON.parse(text);
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortKeys(value[k])]));
  }
  return value;
}

function definition({ name, description, tags, spec }) {
  return sortKeys({ name, description: description ?? '', tags: tags ?? [], spec });
}

function format(def) {
  return JSON.stringify(def, null, 2) + '\n';
}

function varsInEnv() {
  return manifest.vars.filter((v) => process.env[v]).map((v) => [v, process.env[v]]);
}

function tokenize(text) {
  for (const [v, value] of varsInEnv()) text = text.split(value).join('${' + v + '}');
  return text;
}

function render(text, file) {
  return text.replace(/\$\{([A-Z0-9_]+)\}/g, (token, v) => {
    if (!manifest.vars.includes(v)) return token;
    if (!process.env[v]) fail(`${file} uses ${token} but ${v} is not set`);
    return JSON.stringify(process.env[v]).slice(1, -1);
  });
}

function readFile(file) {
  if (!existsSync(file)) fail(`${file} does not exist. Set the workflow id in ${MANIFEST} and run pull first`);
  const json = JSON.parse(readFileSync(file, 'utf8'));
  if (json._reference_only) fail(`${file} is a reference skeleton, not a deployable workflow`);
  return json;
}

async function live(name, id) {
  if (!id) fail(`${name} has no id in ${MANIFEST}. Copy it from the workflow URL, or run push to create it`);
  return definition((await api('GET', `/${id}`)).data.attributes);
}

async function push(name) {
  const { id, file } = manifest.workflows[name];
  readFile(file);
  const attributes = definition(JSON.parse(render(readFileSync(file, 'utf8'), file)));
  if (id) {
    await api('PATCH', `/${id}`, { data: { id, type: 'workflows', attributes } });
    console.log(`pushed ${file} -> ${name} (${id})`);
  } else {
    const created = await api('POST', '', { data: { type: 'workflows', attributes } });
    manifest.workflows[name].id = created.data.id;
    writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`created ${name} (${created.data.id}) from ${file}, id saved to ${MANIFEST}`);
  }
}

function fileAt(ref, file) {
  const { status, stdout } = spawnSync('git', ['show', `${ref}:${file}`], { encoding: 'utf8' });
  return status === 0 ? tokenize(format(definition(JSON.parse(stdout)))) : null;
}

for (const name of names) {
  const { id, file } = manifest.workflows[name];

  if (!id && !only && (command === 'pull' || command === 'diff')) {
    console.log(`skipped ${name}: no id in ${MANIFEST}`);
    continue;
  }

  if (command === 'deploy') {
    if (!existsSync(file)) continue;
    const before = fileAt(arg, file);
    const after = tokenize(format(definition(readFile(file))));
    if (before === after) continue;
    if (!id) {
      await push(name);
      continue;
    }
    const current = tokenize(format(await live(name, id)));
    if (current === after) {
      console.log(`${name}: already live`);
    } else if (before !== null && current !== before) {
      console.error(`FAIL ${name} was edited in Datadog after ${arg}. Run the snapshot to bring that edit into the repo, then merge again.`);
      process.exitCode = 1;
    } else {
      await push(name);
    }
  }

  if (command === 'pull') {
    writeFileSync(file, tokenize(format(await live(name, id))));
    console.log(`pulled ${name} -> ${file}`);
  }

  if (command === 'diff') {
    const dir = mkdtempSync(join(tmpdir(), 'dd-workflow-'));
    const repo = join(dir, `${name}.repo.json`);
    const remote = join(dir, `${name}.live.json`);
    writeFileSync(repo, tokenize(format(definition(readFile(file)))));
    writeFileSync(remote, tokenize(format(await live(name, id))));
    const { status } = spawnSync('git', ['diff', '--no-index', '--', repo, remote], { stdio: 'inherit' });
    if (status === 0) console.log(`${name}: in sync`);
    else process.exitCode = 1;
  }

  if (command === 'push') await push(name);
}
