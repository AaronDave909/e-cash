# e-cash

A small Node.js/Express environment for an e-wallet operations demo. A partner-gateway outage cascades through
bills-pay and wallet-transfer. fault-ui drives the traffic, the fault, and the reset. mock-jira stores tickets in
memory. This branch has no monitoring agent and no workflow automation.

```text
[ fault-ui :8080: control panel + live ticket table, proxies /api/* ]
        ├──► bills-pay :8001 ───────┐
        ├──► wallet-transfer :8002 ─┴──► partner-gateway :8003
        ├──► auth-service :8005
        └──► mock-jira :8004
```

| Service | Port | What it does |
| --- | --- | --- |
| `bills-pay` | 8001 | `POST /pay-bill` calls the gateway (200, or 502/504 when the gateway is degraded). `POST /pay-bill/invalid` returns a normal user error (400 `INVALID_BILLER_ACCOUNT`). `GET /health`, and `?deep=true` also checks the gateway |
| `wallet-transfer` | 8002 | `POST /transfer` calls the gateway (200, or 502/504). `GET /health` |
| `partner-gateway` | 8003 | `POST /settle` returns 200, or 503 `503_POOL_EXHAUSTED` in fault mode. `GET /health`. `POST /admin/fault`. `POST /admin/reset` is idempotent |
| `auth-service` | 8005 | `POST /login` returns 200 for the demo password, or 401 `FAILED_LOGIN`. Credentials are never logged. `GET /health` |
| `mock-jira` | 8004 | In-memory tickets: `GET`/`POST`/`DELETE /tickets` and `PATCH /tickets/:id`. A POST with the fingerprint of an Open ticket increments its `duplicate_count` |
| `fault-ui` | 8080 | One static page plus a proxy from `/api/<service>/*` to the services, so there is one port and no CORS |

## Logs and the zero-PII contract

- Every response writes one compact JSON completion log to stdout:
  `msg, method, path, status_code, error_code (on 4xx/5xx), dependency, duration_ms, request_id`. 5xx responses log at
  `error` and 4xx at `warn`.
- `services/shared/requestIdMiddleware.js` reads `X-Request-ID` (or generates a UUIDv4), echoes it back, and passes it
  to the gateway.
- Payloads carry only synthetic `biller_code` and `channel` values. `user_id`, `account_number`, `mobile_number` and
  `transaction_id` never appear, and `scripts/smoke.mjs` fails if they do.

## Run it

The repository includes `.devcontainer/devcontainer.json` (Node 20 + Docker-in-Docker, port 8080 forwarded).
**Code > Codespaces > Create codespace** gives you a shell with Docker and Compose ready. The same command works on
any machine with Docker.

```bash
docker compose up -d --build
```

```bash
node scripts/smoke.mjs
```

Open port **8080**. The smoke test drives every behavior through fault-ui and exits non-zero on any mismatch:
baseline 200s, 15 × 400, 30 × 401 brute-force logins, the 503 storm (25 × 502), an idempotent reset, and mock-jira
CRUD.

In fault-ui, check baseline 200s, 400 user errors, the 503 storm, **Manual Reset Gateway**, and the ticket table.
Select **Clear Local Tickets** before a fresh pass. Nothing in this branch creates tickets on its own. The ticket
API is there for the smoke test and for anything you post to mock-jira.

## Local development without Docker

```bash
npm install
```

```bash
npm run local:start
```

```bash
LOG_DIR=.local/logs npm run smoke
```

```bash
npm run check
```

```bash
npm run local:stop
```

`npm run smoke` with `LOG_DIR` set also checks the logs. Every line must be JSON, and every completion log must carry
`status_code`, `dependency`, `request_id` and `error_code` (on errors). No log may contain a PII field name, and
auth-service logs may not contain credentials. `npm run check` checks the Compose topology, every Dockerfile `COPY`
source inside its build context, and the devcontainer.

## Repository layout

```text
docker-compose.yml        the 6 app containers
.devcontainer/            Codespaces: Node 20 + Docker-in-Docker, port 8080
services/shared/          logger.js, requestIdMiddleware.js, upstream.js
services/<service>/       index.js, package.json, Dockerfile (built with context ./services)
fault-ui/                 server.js (static + /api proxy), public/index.html
scripts/                  run-local.sh, smoke.mjs, check-static.mjs
```

## Out of scope

There is no consumer wallet UI, real login (auth-service only checks one demo password), real database, or real
payment integration. This branch has no monitoring agent, no alert routing, and no workflow automation.
