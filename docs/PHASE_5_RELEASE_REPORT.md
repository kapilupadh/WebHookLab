# Phase 5 release report

**Recommendation: NO-GO for public launch.** Upload protections, backup/restore, and representative HTTPS behavior passed locally. A clean dependency installation, the full socket-based suite, and startup behind the shipped Docker/Nginx stack remain release gates.

## Changes made

- Added endpoint and global body-read admission limits, 429 retry hints, bounded buffering, a 408 idle and total timeout, and a configurable sustained-rate floor. Disconnected or timed-out bodies are never committed, and admission slots are returned on success and failure.
- Changed single-instance defaults to eight users, four endpoints per user, 32 endpoints globally, and 16 MiB retained captures per endpoint. Production validates that the configured accounts can receive their allocations and reserves at least 25% of the SQLite page budget for other records and overhead. The default upload limits are eight globally and two per endpoint.
- Fixed the frontend's isolated package graph by declaring its Node type dependency directly. The committed lock previously relied on ancestor `node_modules` for this dependency. Added canonical resolution and verified tarball integrity for the existing backend Node type pin. Other frontend package pins were preserved. Removed the now-unneeded direct `raw-body` dependency from the backend; Express retains its own transitive copy.
- Added a multi-stage Docker build, a single-instance Compose configuration, a non-root Nginx HTTPS proxy, persistent SQLite and backup volumes, restart policies, readiness checks, and a loopback-only HTTPS smoke script.
- Added online SQLite backups, integrity verification, and restores into new files. Backups are mode 0600 and destination names are never overwritten.
- Added aggregate HTTP and replay outcome counters, uptime, SQLite/WAL statistics, and storage-pressure warnings. The metrics endpoint is loopback-only and denied at the proxy. Logs omit paths, headers, credentials, and bodies.

No new schema migration is required. SQLite remains at version 3. Existing session hashes, endpoint ownership, and captures are preserved. Authentication, Origin and CSRF enforcement, SSE ownership, public webhook semantics, receiver rotation, and replay DNS pinning and redirect refusal remain in place.

## Verification performed

| Command or scenario                                               | Result                                                                                                                                                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`, `npm run typecheck:frontend`, `npm run lint` | Passed.                                                                                                                                                                                              |
| `npm run build`, `npm run build:frontend`                         | Passed using installed dependencies.                                                                                                                                                                 |
| `npm run test:frontend`                                           | **17 passed.**                                                                                                                                                                                       |
| `npx --no-install vitest run --exclude test/integration.test.ts`  | **31 passed.** Includes upload concurrency and cleanup, idle/rate/deadline timeouts, auth and isolation, replay safeguards, migration, metrics, live-WAL backup and restore, and the TLS proxy test. |
| `npm test`                                                        | **31 passed, 16 blocked.** The socket-based Supertest fixture failed to bind loopback with `EPERM`. The independent 39/39 baseline was not reproduced in this sandbox.                               |
| Staged backend and frontend `npm ci --no-audit --fetch-retries=0` | Blocked by registry DNS `ENOTFOUND` while fetching pinned tarballs including `zod@4.6.5` and `tapable@2.3.3`. The working installs were preserved.                                                   |
| Staged `npm ci --dry-run --offline --no-audit` for both manifests | Passed lock graph validation. A dry-run does not verify tarball installation.                                                                                                                        |
| `docker compose config -q` with local test values                 | Passed.                                                                                                                                                                                              |
| `docker compose build` and the loopback HTTPS script              | Blocked. The Docker daemon socket was absent and the sandbox denied loopback connections with `EPERM`.                                                                                               |

The representative proxy test performed a certificate-verified TLS handshake over in-process streams. It verified the external HTTPS origin, trusted forwarded headers, secure cookie flags, CSRF rejection, cross-account authorization and SSE, signed public capture with exact bytes, private history after reopening SQLite, logout, and disabled production replay. The test does not exercise Nginx, Docker networking, or the target host.

## Hosting and configuration

Use a continuously running single host with Docker Compose, Node 26 images, a private persistent local filesystem, an independent backup destination, and an HTTPS certificate and private key. The application container is configured for up to 1 GiB of memory. Leave room for the proxy, OS and builds. The backend port must remain private. Production registration and replay default to disabled. No application signing secret or paid service is required. The TLS private key and stored backups must be kept private. The replay operator token is a backend-only local testing setting.

After approval, configure the target origin, certificate and persistent volume, then run the build, backup and migration steps and `docker compose up -d --wait` using the same project name. Follow the [deployment guide](deployment.md) for exact commands, scheduled backups, restore drills and the HTTPS checklist. To roll back, stop the service and run the previous image against a verified pre-release backup restored to a new path. Keep the newer database and WAL for reconciliation.

## Open release gates

1. Run a clean install for both manifests from a registry-connected host, then repeat the type checks, builds, and full backend and frontend suites.
2. Build both images and run the loopback-only Compose HTTPS rehearsal. Verify the shipped Nginx streaming behavior, certificate permissions, storage ownership and persistence through restart, and backup restoration on that host.
3. On the intended host, verify DNS, certificate chain, direct backend restrictions, health checks, log handling, capacity, backup scheduling, and a rollback drill before admitting traffic.

SQLite serializes writes and the app's SSE and limiters are process-local. The database page cap does not cap WAL or backup growth. Sleeping hosts can miss webhooks and reset streams. No public deployment, domain changes, service provisioning, or Git commit was performed.

## Final gate recheck

| Gate                   | Status      | Command and exit                                                                                                                                                                   | Evidence and required next action                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clean frontend install | **BLOCKED** | In a fresh repository-local frontend copy, `npm ci --dry-run --offline --no-audit --no-fund --fetch-retries=0` exited 0. The actual online and offline `npm ci` attempts exited 1. | The manifest matches all 185 registry-backed lock entries, and the lock has no local links. The online attempt failed resolving the registry for `tapable@2.3.3`; offline reported that tarball missing. Run a real clean install, confirm local dependency resolution, and rerun frontend tests and build on a registry-connected host. |
| Docker/Nginx HTTPS     | **BLOCKED** | `docker compose --project-name webhooklab-smoke-final config -q` exited 0. The matching `build` exited 1. The smoke script exited 1.                                               | Neither the Docker Desktop socket nor the default Docker socket was available. The smoke script also hit `connect EPERM` on loopback port 8443. Run the loopback-only disposable stack with the Docker engine running, then complete the HTTPS smoke and persistence checks.                                                             |

The recheck reproduced 31 backend passes and 16 socket-blocked cases in the full suite, plus 17 frontend passes from the existing dependency tree. The existing frontend tree has nine external dependency symlinks; those regression runs are not evidence that the clean install gate passed. The updated smoke script checks foreign Origin rejection, custom responses, private request history, and optionally persistence across a supervised restart. No Docker runtime logs exist from this attempt because the stack never started. See [final release verification](FINAL_RELEASE_VERIFICATION.md) for commands and exit codes.
