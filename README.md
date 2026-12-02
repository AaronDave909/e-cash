# gcc-aiops-poc

A small Node.js/Express environment that shows Datadog AIOps for an e-wallet operations team (GCC / L2 App Support).
A partner-gateway outage cascades through bills-pay and wallet-transfer. Datadog then handles the incident end to end:

1. It collapses the alert storm into **one Work Item**.
2. It runs **Bits Investigation once** for an error it has not seen before.
3. It caches the root cause in a **Datadog Datastore**, so a repeat outage costs **0 AI credits**.
4. It heals the gateway immediately through a **Private Action Runner**.
5. It records a ticket in a local `mock-jira`.

A second scenario routes to a different team. A brute-force login burst on `auth-service` opens its own Work Item.
Self-heal skips it, and `gcc-jira-sync` assigns its GCCOPS bug to the security team and leaves it open.

The demo is black-box by design. Datadog has no access to this repository, and root-cause analysis uses only
runtime telemetry.

```text
[ fault-ui :8080: control panel + live ticket table, proxies /api/* ]
        ├──► bills-pay :8001 ───────┐
        ├──► wallet-transfer :8002 ─┴──► partner-gateway :8003
        ├──► auth-service :8005
        └──► mock-jira :8004 ◄──────────────┼─── [ Datadog Private Action Runner ] ──► Datadog Cloud
                                                   (outbound HTTPS only)            Event Mgmt, Workflow,
                                                                                    Datastore, Bits AI
```

| Service | Port | What it does |
| --- | --- | --- |
| `bills-pay` | 8001 | `POST /pay-bill` calls the gateway (200, or 502/504 when the gateway is degraded). `POST /pay-bill/invalid` returns a normal user error (400 `INVALID_BILLER_ACCOUNT`). `GET /health`, and `?deep=true` also checks the gateway |
| `wallet-transfer` | 8002 | `POST /transfer` calls the gateway (200, or 502/504). `GET /health` |
| `partner-gateway` | 8003 | `POST /settle` returns 200, or 503 `503_POOL_EXHAUSTED` in fault mode. `GET /health`. `POST /admin/fault`. `POST /admin/reset` is idempotent |
| `auth-service` | 8005 | `POST /login` returns 200 for the demo password, or 401 `FAILED_LOGIN`. Credentials are never logged. `GET /health` |
| `mock-jira` | 8004 | In-memory tickets: `GET`/`POST`/`DELETE /tickets` and `PATCH /tickets/:id`. A POST with the fingerprint of an Open ticket increments its `duplicate_count` |
| `fault-ui` | 8080 | One static page plus a proxy from `/api/<service>/*` to the services, so there is one port and no CORS |
| `datadog-agent` | none | APM on 8126 inside the network, container logs, and Process/Container monitoring |
| `dd-private-action-runner` | none | Profile `runner`. Runs `com.datadoghq.http.request` against the Compose hostnames |

## Telemetry and the zero-PII contract

- `bills-pay`, `wallet-transfer`, `partner-gateway` and `auth-service` load `dd-trace` through `NODE_OPTIONS="--require dd-trace/init"`
  with `DD_ENV=gcc-poc`, `DD_VERSION=1.0.0`, `DD_LOGS_INJECTION=true` and `DD_SERVICE=<name>`. The trace context passes
  from bills-pay and wallet-transfer into partner-gateway, so the Service Map links all three.
- Every response writes one compact JSON completion log to stdout:
  `msg, method, path, status_code, error_code (on 4xx/5xx), dependency, duration_ms, request_id`. dd-trace adds
  `dd.trace_id`, `dd.span_id`, `dd.service` and `dd.env`. 5xx responses log at `error` and 4xx at `warn`, and the
  gateway monitors filter on `@status_code`. The brute-force monitor filters on `@error_code:FAILED_LOGIN`.
- `services/shared/requestIdMiddleware.js` reads `X-Request-ID` (or generates a UUIDv4), echoes it back, passes it to
  the gateway, and tags the active span with `request.id` and `dependency`.
- Payloads carry only synthetic `biller_code` and `channel` values. `user_id`, `account_number`, `mobile_number` and
  `transaction_id` never appear, and `scripts/smoke.mjs` fails if they do.

## Run it in GitHub Codespaces

The repository includes `.devcontainer/devcontainer.json` (Node 20 + Docker-in-Docker, port 8080 forwarded).
**Code > Codespaces > Create codespace** gives you a shell with Docker and Compose ready. The steps below work the same
on any machine with Docker.

### Stage 1: application containers (no Datadog key needed)

```bash
docker compose up -d --build bills-pay wallet-transfer partner-gateway auth-service mock-jira fault-ui
```

```bash
node scripts/smoke.mjs
```

Open the forwarded port **8080**. The smoke test drives every behavior through fault-ui and exits non-zero on any
mismatch: baseline 200s, 15 × 400, 30 × 401 brute-force logins, the 503 storm (25 × 502), an idempotent reset, and
mock-jira CRUD.

### Stage 2: the Datadog Agent

```bash
cp .env.example .env
```

Set `DD_API_KEY` and `DD_SITE` (for example `datadoghq.com` or `ap1.datadoghq.com`) in `.env`, then start the agent:

```bash
docker compose up -d
```

Start **Baseline Traffic** in fault-ui. Within a few minutes, **APM > Service Map** for `env:gcc-poc` shows
bills-pay and wallet-transfer, both linked to partner-gateway.

### Private Action Runner enrollment (3 steps)

1. **Create the runner in Datadog.** Open **Actions > Private Action Runners > New Private Action Runner**. Name it
   `gcc-runner`, choose **Docker** and **Workflow Automation**, and allow only the **HTTP request** action
   (`com.datadoghq.http.request`).
2. **Enroll into `runner-config/`.** Run the enrollment command the page shows, but change its config volume to
   `-v "$PWD/runner-config:/etc/dd-action-runner/config"` and add
   `-e DD_PRIVATE_RUNNER_CONFIG_DIR=/etc/dd-action-runner/config`. Enrollment writes `runner-config/config.yaml`, which
   is git-ignored and holds the runner's private key. Compare it with `runner-config/config.yaml.example` and keep
   `actionsAllowlist` limited to `com.datadoghq.http.request`.
3. **Start the runner.**

   ```bash
   docker compose --profile runner up -d
   ```

   Wait until the runner shows **Connected** in Datadog. It only makes outbound HTTPS connections, and it reaches
   `partner-gateway:8003` and `mock-jira:8004` by Compose service name.

### Datadog configuration (in this order)

| # | What | Guide |
| --- | --- | --- |
| 1 | Log facets (`@status_code` as a measure, plus `@error_code`, `@dependency`, `@request_id`) | [workflow_setup.md §0](datadog/workflow_setup.md#0-prerequisites) |
| 2 | 4 log monitors (3 gateway, 1 brute-force), with auto-investigate **off** | [datadog/monitors.json](datadog/monitors.json) |
| 3 | Correlation pattern and `GCC` project | [datadog/event_correlation_spec.md](datadog/event_correlation_spec.md) |
| 4 | Datastore `gcc_known_error_cache` | [datadog/datastore_schema.md](datadog/datastore_schema.md) |
| 5 | HTTP connections through the runner, the workflow, and the "Upon work item creation" rule | [datadog/workflow_setup.md](datadog/workflow_setup.md) |
| 6 | GCCOPS status `Duplicate`, its transition, the Duplicate link type, and the team owner map | [datadog/jira_sync_setup.md](datadog/jira_sync_setup.md) |

To import the monitors through the API instead of **Import from JSON**, run this. It needs an application key with
monitor write permission:

```bash
jq -c '.[]' datadog/monitors.json | while read -r m; do curl -sS -X POST "https://api.${DD_SITE}/api/v1/monitor" -H "DD-API-KEY: ${DD_API_KEY}" -H "DD-APPLICATION-KEY: ${DD_APP_KEY}" -H "Content-Type: application/json" -d "$m"; echo; done
```

[`datadog/workflow_blueprint.json`](datadog/workflow_blueprint.json) is a reference skeleton with `REPLACE_WITH_*`
placeholders. It cannot be imported in one click. The authoritative guide is
[`workflow_setup.md`](datadog/workflow_setup.md), and the human-readable runbook is
[`playbooks/rb-partner-gateway-reset.yaml`](playbooks/rb-partner-gateway-reset.yaml).

### Workflow version control

Git is the source of truth for the workflows listed in [`datadog/workflows.json`](datadog/workflows.json). Two GitHub
Actions keep Datadog in sync, so nobody has to run commands:

- **Deploy Datadog workflows** runs on every merge to `main` that changes a `datadog/*.json` file. It pushes only the
  workflows whose files changed. If a workflow was edited in the Datadog UI since the last repo version, it fails
  instead of overwriting that edit.
- **Snapshot Datadog workflows** runs daily and from **Actions > Snapshot Datadog workflows > Run workflow**. It pulls
  the live workflows and opens (or updates) a `datadog-snapshot` PR when something was edited in the UI. Merging it
  records the version in git without changing Datadog.

To change a workflow, edit and test it in a UI draft, then run the snapshot and merge its PR, or edit the JSON in a PR
directly. To roll back, revert the PR in GitHub. Version history is the file's **History** view in GitHub.

One-time setup in the GitHub repo settings:

1. **Secrets and variables > Actions > Secrets**: `DD_API_KEY`, and `DD_APP_KEY` with `workflows_read` and
   `workflows_write`.
2. **Secrets and variables > Actions > Variables**: `DD_SITE`, plus `DD_DATASTORE_ID`, the `DD_CONN_*` connection
   IDs, and `JIRA_ACCOUNT_SECURITY`. The workflow files store these as `${VAR}` tokens.
3. **Actions > General > Workflow permissions**: enable **Allow GitHub Actions to create and approve pull requests**.
4. Copy each existing workflow's ID from its Datadog URL into `datadog/workflows.json`, merge, and run the snapshot
   once to bring the live versions into the repo.

The same script runs locally with the values from `.env`:

```bash
npm run workflows -- pull [name]   # live workflow -> datadog/*.json
npm run workflows -- diff [name]   # repo vs live, exits 1 on drift
npm run workflows -- push [name]   # repo -> live; creates the workflow when its id is empty
```

## Demo runbook and verification criteria

Before each rehearsal, select **Clear Local Tickets** in fault-ui. To make Run #1 a cache miss again, delete the
Datastore item (see [datastore_schema.md](datadog/datastore_schema.md#reset-the-demo)).

1. **Phase 1 local smoke test (no `DD_API_KEY`).** Start the 6 app containers and run `node scripts/smoke.mjs`. It
   should end with `PASS`. In fault-ui, check baseline 200s, 400 user errors, the 503 storm, **Manual Reset Gateway**,
   and the ticket table.
2. **Multi-service telemetry.** With the agent running and baseline traffic on, the APM Service Map shows the 3
   services linked. In the Log Explorer, select a bills-pay log and open **View Trace**. The trace spans bills-pay →
   partner-gateway, and `request_id` is the same in both services' logs. No PII appears, and Datadog has no GitHub
   connection.
3. **Normal user errors are ignored.** Select **Simulate Normal User Errors (15x 400)**. The 400 logs and traces appear
   in Datadog, but no monitor alerts, no Work Item or ticket is created, and no Bits credits are used.
4. **Run #1: alert storm with an unseen error.** With the runner started, select **Trigger Cascading 503 Storm (25x)**.
   The three monitors go **RED**, and 25 or more errors collapse into **1 Work Item**. **1 Bits Investigation** runs, and
   **1 ticket** (`rca_source: bits_ai`) appears in fault-ui and becomes Resolved. The gateway badge returns to
   **GREEN**, and `gcc_known_error_cache` now holds the fingerprint with `hit_count: 1`.
5. **Run #2: known repeat error with 0 credits.** Before you start, check that Work Item #1 is **Closed** (it closes
   automatically after the monitors recover, about 1–2 min after the heal) and that 5 minutes have passed since the
   heal. Trigger the storm again. **Work Item #2** opens and the workflow hits the cache. Bits AI is skipped, so 0
   credits are used. A new ticket with `rca_source: datadog_datastore_cache` appears and becomes Resolved, the gateway
   heals immediately, and `hit_count` becomes 2.
6. **Brute-force login goes to the security team.** Select **Simulate Brute-force Login (30x 401)**. The brute-force
   monitor goes **RED** and opens a separate Work Item, `auth-service outage in gcc-poc`. The self-heal run ends at
   `Is_gateway_outage`: no Bits Investigation, no gateway reset, and no mock-jira ticket. The GCCOPS bug is assigned to
   `JIRA_ACCOUNT_SECURITY` with the `security` label. After the monitor recovers, the bug gets a comment and stays open.

## Local development without Docker

Use this when Docker is not available. It runs the same six services as Node processes on localhost. dd-trace still
loads and injects trace IDs into the logs, and it drops spans because no agent is listening.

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
`status_code`, `dependency`, `request_id` and `error_code` (on errors). The four traced services must also carry
`dd.trace_id`, no log may contain a PII field name, and auth-service logs may not contain credentials. `npm run check` checks what cannot run without Docker or a
Datadog org: the Compose topology, every Dockerfile `COPY` source inside its build context, the devcontainer, the
runner allowlist, and the structure of the Datadog artifacts.

## Repository layout

```text
docker-compose.yml        6 app containers + datadog-agent + private action runner (profile runner)
.env.example              DD_API_KEY, DD_SITE, DD_APP_KEY and workflow IDs for scripts/workflows.mjs
.github/workflows/        Datadog workflow deploy (on merge) and daily snapshot
.devcontainer/            Codespaces: Node 20 + Docker-in-Docker, port 8080
runner-config/            config.yaml.example (allowlist: com.datadoghq.http.request)
services/shared/          logger.js, requestIdMiddleware.js, upstream.js
services/<service>/       index.js, package.json, Dockerfile (built with context ./services)
fault-ui/                 server.js (static + /api proxy), public/index.html
datadog/                  monitors.json, event_correlation_spec.md, datastore_schema.md,
                          workflow_setup.md, workflow_blueprint.json, workflows.json (synced workflows)
playbooks/                rb-partner-gateway-reset.yaml
scripts/                  run-local.sh, smoke.mjs, check-static.mjs, workflows.mjs
```

## Out of scope

There is no consumer wallet UI, real login (auth-service only checks one demo password), real database or real payment integration. The demo has no code-fix or PR
scenarios and no GitHub linking. It uses no live Jira, has no L3 escalation, and adds no artificial delay before
remediation.
