#!/usr/bin/env node
// Static checks for the runnable app: compose topology, Dockerfile COPY sources against their
// build context, and the devcontainer.
//   npm run check
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
let checks = 0;
const failures = [];
function expect(cond, message) {
  checks++;
  if (!cond) failures.push(message);
}

// ---- docker-compose.yml
const compose = YAML.parse(read('docker-compose.yml'), { merge: true });
const svc = compose.services;
const APPS = { 'bills-pay': 8001, 'wallet-transfer': 8002, 'partner-gateway': 8003, 'mock-jira': 8004, 'auth-service': 8005 };

expect(JSON.stringify(Object.keys(svc).sort()) === JSON.stringify(
  ['auth-service', 'bills-pay', 'fault-ui', 'mock-jira', 'partner-gateway', 'wallet-transfer']),
  `compose services are exactly the 6 app services, got ${Object.keys(svc)}`);

for (const [name, port] of Object.entries(APPS)) {
  const s = svc[name];
  expect(s.build.context === './services', `${name} build.context is ./services`);
  expect(s.build.dockerfile === `${name}/Dockerfile`, `${name} build.dockerfile is ${name}/Dockerfile`);
  expect(String(s.environment.PORT) === String(port), `${name} PORT=${port}`);
  expect(!s.ports, `${name} publishes no host port (only fault-ui does)`);
  const pkg = JSON.parse(read(`services/${name}/package.json`));
  expect(pkg.dependencies.pino && !pkg.dependencies['dd-trace'], `${name} package.json has pino and no dd-trace`);
}
for (const name of ['bills-pay', 'wallet-transfer']) {
  expect(svc[name].environment.PARTNER_GATEWAY_URL === 'http://partner-gateway:8003', `${name} PARTNER_GATEWAY_URL`);
}
const ui = svc['fault-ui'];
expect(JSON.stringify(ui.ports) === JSON.stringify(['8080:8080']), 'fault-ui publishes 8080');
for (const [k, v] of Object.entries({ BILLS_PAY_URL: 'http://bills-pay:8001', WALLET_TRANSFER_URL: 'http://wallet-transfer:8002',
  PARTNER_GATEWAY_URL: 'http://partner-gateway:8003', MOCK_JIRA_URL: 'http://mock-jira:8004',
  AUTH_SERVICE_URL: 'http://auth-service:8005' })) {
  expect(ui.environment[k] === v, `fault-ui ${k}=${v}`);
}

// ---- Dockerfiles: every COPY source exists inside its build context
for (const [name, s] of Object.entries(svc).filter(([, s]) => s.build)) {
  const context = join(ROOT, s.build.context);
  const dockerfile = join(context, s.build.dockerfile);
  expect(existsSync(dockerfile), `${name} Dockerfile exists at ${s.build.dockerfile}`);
  if (!existsSync(dockerfile)) continue;
  const copies = readFileSync(dockerfile, 'utf8').split('\n').filter((l) => /^COPY\s/.test(l));
  expect(copies.length > 0, `${name} Dockerfile has COPY lines`);
  for (const line of copies) {
    const parts = line.trim().split(/\s+/).slice(1).filter((p) => !p.startsWith('--'));
    for (const src of parts.slice(0, -1)) {
      expect(!src.startsWith('..'), `${name}: COPY ${src} has no parent path`);
      expect(existsSync(join(context, src)), `${name}: COPY source ${src} exists in context ${s.build.context}`);
    }
  }
}

// ---- devcontainer
const dev = JSON.parse(read('.devcontainer/devcontainer.json'));
expect(dev.forwardPorts && dev.forwardPorts.includes(8080), 'devcontainer forwards 8080');
expect(Object.keys(dev.features || {}).some((f) => f.includes('docker-in-docker')), 'devcontainer enables docker-in-docker');

if (failures.length) {
  for (const f of failures) console.error(`FAIL ${f}`);
  console.error(`\n${failures.length} of ${checks} static checks failed`);
  process.exit(1);
}
console.log(`PASS ${checks} static checks`);
