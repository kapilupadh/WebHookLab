# Final release verification

**Recommendation: NO-GO.** Neither release gate passed in this environment.

## Environment

Audited `/Users/kapilupadhyaya/Public/VS-Code/WebHookLab` with Node 26.13.0, npm 11.20.0, Docker Compose v5.6.1, and the public npm registry configured. The checkout already contained uncommitted Phase 5 work. The existing dependency tree and development database were preserved. No public deployment, commit, or push took place.

## Gate 1 — clean frontend dependencies

**BLOCKED.** The manifest and lock root agree. All 185 locked package entries have registry URLs and integrity hashes, and none is a local link. The existing frontend installation has nine external symlinks, including React, React DOM, React Router, Lucide, and Tailwind-related packages.

The install ran from a fresh frontend copy under the repository's ignored `.npm-cache` directory, starting without a local `node_modules`. No symlinks were supplied.

| Command                                                             | Exit | Evidence                                                 |
| ------------------------------------------------------------------- | ---: | -------------------------------------------------------- |
| `curl --noproxy '*' -IsS --max-time 4 https://registry.npmjs.org/`  |    6 | Registry hostname could not be resolved.                 |
| `npm ci --dry-run --offline --no-audit --no-fund --fetch-retries=0` |    0 | npm accepted the lock graph.                             |
| `npm ci --no-audit --no-fund --fetch-retries=0`                     |    1 | `ENOTFOUND registry.npmjs.org` fetching `tapable@2.3.3`. |
| `npm ci --offline --no-audit --no-fund --fetch-retries=0`           |    1 | `ENOTCACHED` for the same tarball.                       |

The npm runs directed logs to the repository's ignored cache directory. Partial staged dependencies were removed if present. The lockfiles and working installation were left intact. Clean-install frontend tests and build could not run.

## Gate 2 — Docker/Nginx over HTTPS

**BLOCKED.** Compose config validated with `API_BASE_URL=https://localhost:8443`, a repository-local test certificate directory, a loopback publish address, and disposable project name `webhooklab-smoke-final`. No containers, images, or data volumes were created. There were no application or proxy runtime logs to inspect. The temporary certificate and key were removed.

| Command                                                                                                  | Exit | Evidence                                                                    |
| -------------------------------------------------------------------------------------------------------- | ---: | --------------------------------------------------------------------------- |
| `docker compose version`                                                                                 |    0 | Compose CLI v5.6.1.                                                         |
| `docker info --format '{{.ServerVersion}}'`                                                              |    1 | Docker Desktop engine socket absent.                                        |
| `docker --context default info --format '{{.ServerVersion}}'`                                            |    1 | Default engine socket absent.                                               |
| `docker compose --project-name webhooklab-smoke-final config -q`                                         |    0 | Compose model accepted with test environment values.                        |
| `docker compose --project-name webhooklab-smoke-final build`                                             |    1 | Engine socket absent before image construction.                             |
| `node --check scripts/https-smoke.mjs`                                                                   |    0 | Script syntax valid.                                                        |
| `NODE_EXTRA_CA_CERTS=PATH_TO_TEST_CERT SMOKE_ORIGIN=https://localhost:8443 node scripts/https-smoke.mjs` |    1 | `connect EPERM` on IPv4 and IPv6 loopback, before HTTP or TLS verification. |

The smoke script now checks foreign Origin and missing-CSRF rejection separately, exact capture bytes and private history, SSE delivery, tenant isolation, custom response status/body/header, rotation, and logout. Its optional interactive restart check verifies the same session, capture, and response settings after the operator restarts the disposable app.

## Regression and security checks

These commands used the already-installed workspace dependencies. They do not establish clean dependency reproducibility.

| Command                                                           |   Exit | Result                                                                                                                                     |
| ----------------------------------------------------------------- | -----: | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm test`                                                        |      1 | **31 of 47 passed.** The other 16 stopped at loopback listener setup with `EPERM`.                                                         |
| `npx --no-install vitest run --exclude test/integration.test.ts`  |      0 | **31 of 31 passed.** Includes representative in-process TLS, auth, isolation, upload limits, replay, migration, and SQLite backup/restore. |
| `npm run test:frontend`                                           |      0 | **17 of 17 passed.**                                                                                                                       |
| `npm run typecheck`, `npm run typecheck:frontend`, `npm run lint` | 0 each | Passed.                                                                                                                                    |
| `npm run build`, `npm run build:frontend`                         | 0 each | Passed.                                                                                                                                    |
| `npm run format:check`, `git diff --check`                        | 0 each | Passed.                                                                                                                                    |

The representative TLS test exercises certificate verification and a streaming Node proxy. It is separate from verification of the shipped Docker images and Nginx configuration at runtime. No backend business logic or security controls were changed.

## Required next checks

1. On a registry-connected host, run `npm ci` in a fresh frontend checkout. Check installed module paths and symlink targets, then run frontend tests, lint, typechecking, and the production build. Run the full backend suite where loopback binds are permitted.
2. On a running Docker host, build both images, start a uniquely named loopback-only project with fresh volumes, and run the smoke script with a trusted test certificate and `--pause-for-restart`. Verify logs, restart persistence, backup restoration, and shutdown before removing only the disposable resources. Follow the [deployment guide](deployment.md).
3. Keep launch on hold until both gates pass. Runtime risks still open include certificate and volume permissions, Nginx forwarding and SSE behavior, and clean dependency reproducibility.
