# NexoraEdge runtime node provisioning runbook

This runbook is intentionally a checklist, not an auto-install script. Do not execute it on the existing NexoraEdge dashboard Worker or on a developer's desktop VM.

## Host requirements

- Dedicated supported Ubuntu LTS VPS with a public, stable address.
- SSH key authentication, a separate non-root administrator, automatic security updates.
- Sufficient RAM/disk for the agreed beta capacity; do not schedule customer workloads until capacity is benchmarked.
- Provider firewall: allow SSH only from administrator IPs; allow customer HTTPS traffic only through the approved Cloudflare origin path; deny all public management ports.
- Encrypted off-host backups and external monitoring.

## Installation order

1. Patch OS and verify kernel/cgroup v2 support.
2. Install Docker Engine from the official Docker repository; do not use an untrusted convenience script in production.
3. Configure a dedicated runtime daemon/account. Never expose /var/run/docker.sock to the internet or to customer containers.
4. Install and validate gVisor runsc; configure Docker to use it for untrusted tenant workloads. Keep a tested fallback only for trusted platform services, not customer workloads.
5. Configure firewall, forwarding policy, per-workload networks and explicit egress restrictions.
6. Install the NexoraEdge node agent as a systemd service with a locked-down service account and read-only configuration.
7. Enroll with a one-time token; verify signed requests, replay rejection and node revocation.
8. Run sandbox and resource-exhaustion tests before accepting any customer deployment.
9. Register the node as READY only after all acceptance checks pass.

## First-node acceptance checklist

- [ ] Docker API is not listening on a public TCP port.
- [ ] Customer containers run non-root with all Linux capabilities dropped.
- [ ] Customer containers have no host mounts, devices or Docker socket.
- [ ] gVisor runtime is active for customer workloads.
- [ ] CPU, memory, PID, disk and log limits are enforced.
- [ ] Workload A cannot reach Workload B or node-management services.
- [ ] Metadata service and private control-plane destinations are blocked.
- [ ] Agent outbound authentication, nonce replay protection and revocation pass.
- [ ] Agent restart recovers workload state without duplicate containers.
- [ ] Health-check failure does not replace the previous healthy release.
- [ ] WebSockets, streaming and request-size/time limits are tested through the Cloudflare origin path.
- [ ] Backup restore has been demonstrated.

## Operational safety

Never place customer source execution, Docker daemon access, database ports or SSH management on the same public interface without isolation controls. Never add Cloudflare API tokens, D1 credentials, GitHub PATs, node private keys or customer secrets to this repository. Use the platform's secret store and rotate any credential exposed in logs or commits.
