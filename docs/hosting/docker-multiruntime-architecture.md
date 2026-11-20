# NexoraEdge multi-runtime hosting architecture

Status: proposed implementation foundation; not production-enabled.
Target: retain Cloudflare Free and existing static hosting while adding isolated Node.js, PHP, Python and database workloads on separately provisioned Linux runtime nodes.

## 1. Non-negotiable platform boundaries

- Cloudflare Workers remains the control plane: dashboard/API, authentication, billing, deployment metadata and orchestration.
- Cloudflare D1 remains the source of truth for users, sites, deployments, runtime nodes, allocations and audit events.
- Existing static deployments and the current D1-backed static publisher remain unchanged.
- Cloudflare SaaS custom hostnames and SSL/TLS remain the customer-domain edge. They do not execute application code.
- Customer workloads run only on dedicated Linux runtime nodes. Cloudflare Free is not treated as a container host.
- No customer workload receives D1 credentials, Cloudflare API tokens, GitHub installation credentials, node signing keys or another tenant's environment.
- A deployment is not marked successful until the runtime has started and passed an authenticated health check.

## 2. Logical architecture

    Customer browser
        |
    Cloudflare edge: SaaS custom hostname + TLS
        |
    NexoraEdge domain/router layer
        |-------------------------------|
        |                               |
    static site                         runtime site
    existing static publisher           runtime origin / node router
        |                               |
    D1-backed SiteFile                  node agent + isolated containers
                                        |-- Node.js / Next.js
                                        |-- PHP-FPM + web server
                                        |-- Python ASGI/WSGI
                                        |-- per-site database service

The edge-to-origin mechanism must be verified against the account's actual Cloudflare for SaaS fallback-origin configuration before changing DNS. Preferred origin protection is a private authenticated tunnel where compatible with the selected SaaS origin flow; otherwise use a public origin restricted to Cloudflare ingress, authenticated origin requests and a non-public management port. Never expose Docker's API.

## 3. Runtime components

### Control plane (Worker + D1)

Add runtime-aware site metadata and state transitions without changing the existing static site contract:

- deploymentTarget: STATIC or CONTAINER.
- runtime: NODE, PHP, PYTHON, or STATIC.
- runtimeNodeId, runtimeWorkloadId, runtimePort, runtimeHealth.
- Node inventory: PENDING, ENROLLING, READY, DRAINING, OFFLINE, REVOKED.
- Workload lifecycle: QUEUED, BUILDING, IMAGE_READY, SCHEDULING, STARTING, HEALTH_CHECKING, ACTIVE, FAILED, STOPPING, STOPPED, ROLLING_BACK.
- Persist immutable deployment/image digests, resource requests, health-check results, timestamps and audit events.
- Keep environment values encrypted at rest with a dedicated application-level key; only decrypt in the control plane when creating a short-lived, authenticated workload launch request. Never store secret values in deployment logs.
- Use tenant-scoped queries and unique constraints for site/domain/workload ownership.

The D1 migration must be additive. Do not recreate, rename or delete current tables, users, orders, invoices, static site files, domains or GitHub tokens.

### Node agent

The agent runs as a dedicated unprivileged Linux account and initiates outbound HTTPS polling to the Worker. It must:

- enroll with a one-time, short-lived enrollment token and Ed25519 node key;
- sign every request and enforce nonce/timestamp replay protection;
- receive only jobs allocated to its node;
- verify signed image/artifact digests before launch;
- apply a fixed runtime profile selected by the control plane, never arbitrary Docker flags from a customer;
- report heartbeats, capacity, workload state, health and bounded logs;
- support drain, revoke, stop, cleanup and rollback;
- never expose a Docker socket or privileged host API over the network.

Node revocation is terminal: reject future jobs and invalidate its credentials.

### Container execution

Use Docker Engine with a hardened runtime profile. For arbitrary customer code, prefer gVisor (runsc) as the OCI runtime after validating compatibility on the selected VPS kernel. Docker's ordinary namespace isolation alone is not a sufficient multi-tenant security boundary.

Required baseline for every customer container:

- non-root UID/GID; read-only root filesystem;
- cap-drop ALL, no-new-privileges, default seccomp plus AppArmor where available;
- CPU, memory, PID, disk and file-descriptor quotas;
- bounded tmpfs for writable temporary paths;
- no host PID/network/IPC namespaces, no privileged mode, no host devices;
- no Docker socket, host root, host /proc, or arbitrary host bind mounts;
- per-workload network; deny access to node management, metadata services, other tenants and internal control-plane services;
- explicit egress policy and port allow-list;
- immutable image digest, signed provenance and vulnerability scanning;
- secrets injected at launch through a protected in-memory file or narrowly scoped environment; never baked into images or build layers;
- log redaction, bounded retention and per-tenant accounting.

Do not let customer Dockerfiles run on the runtime host. Build images in isolated, disposable builders; runtime nodes pull only approved immutable image digests.

### Runtime profiles

| Profile | Build/runtime contract | Initial process |
|---|---|---|
| Node.js | Detect package manager and lockfile; install from lockfile; build Next.js/Node app | Explicit customer start command, non-root |
| PHP | Composer install; PHP-FPM with a controlled web server | PHP-FPM + managed web server |
| Python | Resolve requirements/pyproject in isolated build; immutable venv/image | Gunicorn/Uvicorn or configured WSGI/ASGI entrypoint |
| Static | Existing static pipeline | Existing static publisher; no container required |

Do not promise arbitrary framework compatibility until buildpacks, startup detection, health checks and resource policies pass conformance tests.

## 4. Domains and traffic

- Keep customer hostname registration and TLS issuance in the existing SaaS custom-hostname flow.
- Route by normalized, verified hostname to an active site/workload mapping; never trust a customer-supplied Host header as an authorization decision.
- The router must reject unknown, pending, suspended and cross-tenant hostnames.
- Preserve the current static route for static sites. Only CONTAINER sites go to the runtime origin.
- Support HTTP/1.1 keep-alive, HTTP/2 edge termination, WebSocket upgrade, streaming responses, request body limits and configurable timeouts.
- Add origin authentication and request IDs; strip spoofable forwarding headers and set trusted client IP headers only at the edge.
- Do not change fallback origin, wildcard DNS or customer DNS records until the actual Cloudflare SaaS configuration has been inspected and a staged hostname test succeeds.

## 5. Databases

Databases are separate managed services, not shared inside application containers:

- Initial candidates: PostgreSQL and MySQL/MariaDB.
- Each database gets a unique tenant/site identity, generated credentials, private network and quota.
- No database port is publicly published by default.
- Backups are encrypted, scheduled, checksummed and restore-tested.
- Credentials are secret values and are rotated/revoked independently of application deployments.
- D1 remains NexoraEdge's control-plane database; it is not a customer PostgreSQL/MySQL substitute.

Database placement (same VPS versus separate database node) is a capacity and isolation decision. For production customer data, prefer a separate database host or managed database service.

## 6. Deployment state machine

    QUEUED -> SOURCE_FETCHED -> BUILDING -> IMAGE_READY
           -> SCHEDULING -> STARTING -> HEALTH_CHECKING -> ACTIVE
                                                  |             |
                                                  v             v
                                                FAILED      ROLLBACK

1. Authenticate the site owner and check plan, quota and verified domain.
2. Fetch source using a short-lived GitHub credential in a disposable builder.
3. Build an OCI image in an isolated build environment; scan and sign it.
4. Store immutable image digest and build metadata.
5. Select a READY node with sufficient capacity.
6. Agent pulls the image and starts it with the platform-owned runtime profile.
7. Probe readiness from the router and agent; require consecutive successes.
8. Atomically switch hostname routing to the new healthy workload.
9. Keep the previous healthy workload available during a bounded rollback window.
10. On failure, leave the previous active workload untouched and record a useful sanitized error.

The control plane must be idempotent: repeated polls or duplicate delivery cannot create duplicate workloads or move a terminal deployment backwards.

## 7. Capacity and billing

- Enforce per-plan CPU, memory, disk, bandwidth, process and database quotas.
- Reserve capacity before scheduling and release it only after confirmed cleanup.
- Never overcommit memory; CPU overcommit must be explicit and measurable.
- Add node draining and placement-aware rescheduling before advertising high availability.
- Expose usage and limits in the dashboard before enabling paid plans.
- A single VPS is a development/small-beta node, not a highly available production cluster.

## 8. Delivery phases and acceptance gates

### Phase A — repository foundation
- Add additive D1/Prisma models and migrations for nodes, workloads, image artifacts, resource allocations and runtime events.
- Add typed runtime contracts, signed node protocol and unit tests.
- Keep runtime dispatch disabled by default; existing static deploy tests must remain green.

### Phase B — node agent and sandbox
- Provision a clean supported Linux VPS.
- Install Docker Engine rootless or a dedicated isolated daemon, gVisor, firewall and monitoring.
- Enroll one node; verify replay protection, revocation, capacity and drain.
- Run hostile-container tests for privilege escalation surfaces, cross-tenant networking, filesystem access, resource exhaustion and metadata access.

### Phase C — runtime build and routing
- Add isolated OCI builders, image registry, digest verification and runtime profiles.
- Add authenticated hostname router and WebSocket support.
- Test a Next.js app with API route + session + Prisma + Socket.IO, a PHP app and a Python ASGI app.

### Phase D — customer beta
- Enable only for explicitly opted-in test sites and plans with quotas.
- Verify domain issuance, deployment, health checks, logs, rollback, backup/restore and billing.
- Expand only after security and load acceptance.

## 9. Production blockers

This repository alone cannot activate the runtime. Required external prerequisites:

1. A public Linux VPS (not the developer's local VirtualBox guest), initially sized for the chosen beta workload.
2. A domain/origin routing design validated against the existing Cloudflare for SaaS fallback-origin setup.
3. A private OCI registry and isolated image-building capacity.
4. An encrypted backup destination and monitoring/alerting.
5. A reviewed D1 migration and a staged production rollout.

Until these are supplied and tested, the UI/API must report container hosting as NOT_CONFIGURED and continue serving static sites normally.
