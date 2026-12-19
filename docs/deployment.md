# Single-instance deployment and operations

The release is designed for one Node.js 26 process, SQLite on a persistent local volume, and a same-origin HTTPS reverse proxy. Only the proxy publishes a port. It serves files from the built frontend, and routes API and receiver traffic to the backend on an internal network. Neither environment files nor data directories are web roots.

## 1. Host, DNS, and certificates

Provide Docker Engine with Compose v2 or newer, a continuously running Linux host, at least 1 GiB available to the application container, and additional memory for the proxy and build. Allocate persistent local disk for the database, WAL, Docker layers, and a separately retained backup copy. Do not put the SQLite file on a network filesystem. On a non-container host, the same architecture can run under a process supervisor with Nginx and a dedicated non-root Node user.

Point the intended hostname's A record at the host, and publish AAAA only if IPv6 ingress also works. Obtain a certificate for that hostname from your existing certificate process. The package expects a PEM chain and key named `fullchain.pem` and `privkey.pem`. It does not request certificates or configure DNS for you. Mount both read-only. On Linux, allow the Nginx image's non-root user (UID 101 by default) to traverse the certificate directory and read the key. Do not make the key world-readable. Renew the certificate through the same process and reload or restart the proxy so it reads the new files.

## 2. Environment and capacity

Copy `deploy/compose.env.example` to the ignored `deploy/compose.env`. The example binds host loopback on 8443. For a production rollout after approval, set the public HTTPS origin, certificate directory, published address, and port. For example, a site at `https://webhooks.example.com` needs that exact origin, host port 443, and the intended public bind address. Do not append a path. Only expose HTTPS, or configure an HTTP-to-HTTPS redirect separately. Keep `ALLOW_REGISTRATION=false` outside a deliberate provisioning window.

The backend trusts only the proxy's exact internal address, `172.30.50.2/32` in Compose. If the subnet conflicts with the host, change the network, both static addresses, the Nginx upstream, and proxy trust together. The proxy overwrites the client IP and scheme forwarding headers. Keep the backend port private. Vite uses relative `/api`, so credentialed CORS is unnecessary and disabled. Production enforces the expected external Host and HTTPS. Session cookies are Secure, HttpOnly, SameSite=Lax, and host-bound. Authentication does not need a static signing secret. Production replay and the bundled password reset flow stay disabled.

| Setting                                                                 | Default                           | Operational meaning                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAX_USERS` / `ENDPOINTS_PER_USER` / `MAX_ENDPOINTS`                    | 8 / 4 / 32                        | The first two define entitlement. Production refuses a global cap smaller than their product. The global cap also counts legacy endpoints and can be set higher to reserve capacity for them. Development allows an intentionally shared pool.                                     |
| `ENDPOINT_STORAGE_MIB` / `DATABASE_STORAGE_MIB`                         | 16 / 1024                         | Per-endpoint retained capture budget and SQLite page cap. Configured endpoint budgets must reserve at least 25% of the database cap for other records and overhead. The WAL and backups use separate disk space. Existing oversized databases need operator review.                |
| `MAX_BODY_BYTES` / `REQUESTS_PER_ENDPOINT`                              | 1 MiB / 100                       | Bound each body and the number of retained captures. The endpoint byte budget must accommodate one maximum-sized request plus metadata.                                                                                                                                            |
| `UPLOAD_CONCURRENCY` / `UPLOADS_PER_ENDPOINT`                           | 8 / 2                             | Concurrent body reads across the backend and for each endpoint. The global slot count times maximum body size may not exceed 64 MiB, before transient buffer and runtime overhead.                                                                                                 |
| `UPLOAD_IDLE_MS` / `UPLOAD_DEADLINE_MS` / `UPLOAD_MIN_BYTES_PER_SECOND` | 5000 / 20000 / 1024               | Idle and overall deadlines plus a sustained floor, measured over five-second windows. Short uploads completed within the first window are unaffected by the rate floor. Set the rate floor to 0 only if providers demonstrably require it. Idle and overall deadlines still apply. |
| `INGEST_PER_MINUTE` / `RETENTION_DAYS`                                  | 120 / 30 in Compose               | Per-endpoint inbound rate and optional age retention. Outside Compose the age-retention default is disabled.                                                                                                                                                                       |
| Replay                                                                  | 2 concurrent, 10/minute per owner | Local opt-in only. Retains at most 100 attempts per endpoint and shows 25 per capture. Production remains disabled.                                                                                                                                                                |

Uploads exceeding concurrency return 429 with `Retry-After: 1`; stalled or under-rate uploads return 408. Incoming body limits return 413. Timed-out and disconnected bodies are discarded. Nginx streams upstream requests and SSE responses, so the app can enforce body timing. Keep the proxy's upload idle timeout and upstream send/read timeouts in step with the application policy. If another edge buffers uploads, enforce the equivalent slow-client protections at that edge.

## 3. Build, migrate, and start

Run the checks against clean dependencies on the intended OS:

```sh
npm ci
npm --prefix frontend ci
npm run typecheck
npm run typecheck:frontend
npm run lint
npm test
npm run test:frontend
npm run build
npm run build:frontend
```

After approval, use a dedicated Compose project. Keep the name consistent because Compose volume names depend on it.

```sh
docker compose --project-name webhooklab --env-file deploy/compose.env config -q
docker compose --project-name webhooklab --env-file deploy/compose.env build
docker compose --project-name webhooklab --env-file deploy/compose.env run --rm --no-deps app node dist/db/admin.js migrate
docker compose --project-name webhooklab --env-file deploy/compose.env up -d --wait
```

Back up an existing database before migrating. For a fresh installation the named `data` volume starts empty. For an existing installation import a verified backup into a new path on the planned persistent volume before pointing the service at it. The application also checks and applies supported migrations before serving any traffic. The proxy waits for readiness on startup. Both services use non-root users, read-only root filesystems, bounded temporary directories, dropped capabilities, and restart-on-failure behavior via `unless-stopped`. The application uses a private data directory and a restrictive umask. A failed health check marks the service unhealthy; Docker restart policy reacts to process exits, not health status alone.

Enable signup temporarily only behind an operator-only access rule when onboarding initial accounts. Close registration and restart afterward. Email addresses are login identifiers and are not verified by this package. Claim legacy endpoints explicitly with the administrative CLI.

## 4. Health and monitoring

Use `/api/health` for liveness and uptime, and `/api/ready` for SQLite readiness. From the host, check both through the configured HTTPS origin. For internal diagnostics:

```sh
docker compose --project-name webhooklab --env-file deploy/compose.env exec -T app \
  node -e "console.log(await (await fetch('http://127.0.0.1:3000/api/metrics')).text())"
```

Metrics are loopback-only on the backend and denied by the proxy. They include uptime, per-family HTTP failures and disconnects, replay attempts and failures, SQLite page use, WAL size, and available disk bytes where supported. Counters reset at restart. Production logs emit route family, status, and duration without logging URLs, cookies, credentials, or payloads. The proxy disables access logging and limits error output. Restrict operational logs and backup files to operators. Storage pressure is logged when database use reaches 85% of the cap or available disk drops below 128 MiB. Alert on those warnings and sustained 429, 5xx, and readiness failures. Add disk-space monitoring for the actual storage device and backup destination.

## 5. Online backups, restore, and rollback

Use the online backup command from the running application container. SQLite copies a consistent database snapshot while accepting writes. The helper verifies integrity and foreign keys, writes with mode 0600, and refuses existing destination paths.

```sh
docker compose --project-name webhooklab --env-file deploy/compose.env exec -T app \
  node dist/db/admin.js backup "/backups/webhooklab-$(date -u +%Y%m%dT%H%M%SZ).sqlite"
```

Schedule at least daily and before releases. Adjust frequency to the recovery objective. A starting retention policy is seven daily and four weekly snapshots. Verify each new snapshot before expiring older copies. Copy backups to separate protected storage and encrypt at rest if the environment warrants it. The database carries session hashes, account data, and potentially sensitive captures. The Compose backup volume alone does not protect against losing the host. Do not copy only the main file of a live WAL database.

For a restore drill, use a new path on protected storage. Verify the snapshot, restore to a new file, and verify the copy before starting an isolated instance:

```sh
node dist/db/admin.js verify /backups/approved.sqlite
node dist/db/admin.js restore /backups/approved.sqlite /data/restored.sqlite
node dist/db/admin.js verify /data/restored.sqlite
```

Point a disposable instance at the restored path, then verify login and a known capture. To roll back an incompatible release, stop the new process and use a verified pre-migration snapshot restored to a fresh path with the matching old application release. Keep the newer live file and its WAL for reconciliation. Writes made after the snapshot will not appear in the restored copy. Never downgrade the schema marker by hand or overwrite the live file.

## 6. Rehearsal and release checklist

For local Compose rehearsal, use a **disposable** project name such as `webhooklab-smoke`, the loopback bind, a locally trusted test certificate for `localhost`, and explicitly enable signup in the rehearsal environment. Use the same Compose build/start commands with that project name. Run the smoke script with certificate verification intact:

```sh
NODE_EXTRA_CA_CERTS=/absolute/path/to/local-ca.pem SMOKE_ORIGIN=https://localhost:8443 node scripts/https-smoke.mjs --pause-for-restart
```

The script accepts only loopback addresses, creates disposable accounts and records, and sends no third-party requests. At the restart prompt, use a second terminal to restart only the disposable project with `docker compose --project-name webhooklab-smoke --env-file PATH_TO_TEST_ENV restart app`, then check readiness and resume the script. It verifies the same session, saved capture, and custom response after restart. Also test an online backup, restoration into a new volume or file, and graceful shutdown with an SSE connection open. Use `docker compose down` without `-v` to stop the rehearsal without removing its volumes.

| Verification                                                                                                 | Phase 5 status                                                                                                               |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Source lint, typechecks, builds, isolated database migration and restore                                     | Locally exercised. See [release report](PHASE_5_RELEASE_REPORT.md) for exact results.                                        |
| Secure cookies, external HTTPS origin, CSRF, ownership, actual TLS streaming, and persistence across restart | Exercised with a representative Node reverse proxy over in-process TLS streams.                                              |
| Docker images, shipped Nginx config at runtime, and Compose loopback smoke                                   | Compose structure validated. Runtime rehearsal is blocked here because the Docker daemon and loopback binds are unavailable. |
| Real DNS, certificate renewal, actual storage durability, process restart, and public firewall policy        | Verify on the intended host before going live.                                                                               |

When troubleshooting, use readiness and sanitized logs first. For a 403 at the proxy, verify the exact external Host, HTTPS scheme, and trusted upstream address. For a 408 or 429, look at body timeouts, upload admission limits, and upstream buffering. For 507 or storage warnings, check the database cap, WAL, and free disk. For container startup failure, check certificate permissions, volume ownership, and manifest availability. Run a successful clean install, full backend suite and Compose rehearsal before launch.

SQLite serializes writes. The deployment is single-instance because rate limits and SSE events are process-local. Free-tier sleeping hosts can miss requests or reset streams. Provider retries vary, so use an always-on host for important deliveries.
