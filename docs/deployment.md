# Deployment and operations

WebhookLab runs as one Node.js 26 and SQLite process behind a same-origin HTTPS reverse proxy. Build the React app separately and serve only the contents of `frontend/dist`. Route the API and public receivers to Express. Do not mount the repository, environment files, backups, or SQLite storage as web roots.

## Build and configure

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

Set these in a restricted backend environment file or service configuration:

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
API_BASE_URL=https://webhooks.example.com
TRUSTED_PROXY_CIDRS=127.0.0.1/32
DATABASE_PATH=/var/lib/webhooklab/webhooklab.sqlite
ALLOW_REGISTRATION=false
RETENTION_DAYS=30
ENDPOINT_STORAGE_MIB=32
DATABASE_STORAGE_MIB=1024
```

Use the actual proxy address or narrow CIDR. Keep Express inaccessible directly to the internet. If the proxy runs in another network namespace, bind on a private interface and use a firewall so only the proxy can connect. Do not trust a broad proxy network or honor forwarding headers from external clients. Production rejects non-HTTPS management and receiver traffic or a Host that differs from the configured origin. Health endpoints can be probed directly and expose no data.

Registration is open by default only in development. For operator-created accounts, temporarily enable registration behind an operator-only proxy access rule, create the accounts, then disable registration and restart. For intentional self-service, set an appropriate user limit and monitor signup abuse. Email addresses are normalized login identifiers and are not verified by the bundled server.

Start the service with `npm start` under a non-root account, a service manager, and a directory writable only by that service. Proxy timeout and shutdown grace should exceed the application limits. The WebhookLab operator token and replay origins belong only in backend configuration. Replay remains disabled in production even when both settings exist.

## Reverse proxy

Example Nginx locations inside an HTTPS server block for the configured hostname. Add your TLS certificate and HTTP-to-HTTPS redirect separately. Use the browser origin for the Vite API base, leaving its default `/api` prefix.

```nginx
root /srv/webhooklab/frontend/dist;

location ~ ^/(api|w)/ {
    client_max_body_size 10m;
    client_body_timeout 15s;
    proxy_read_timeout 70s;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_pass http://127.0.0.1:3000;
}

location / {
    try_files $uri $uri/ /index.html;
    add_header Content-Security-Policy "default-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
    add_header Strict-Transport-Security "max-age=31536000" always;
}
```

Do not log full request URLs on `/w/` or management routes. Receiver IDs, query values, and request metadata can be sensitive. Disable the proxy's default access log for those locations or use a sanitized format without paths, query strings, cookies, authorization, or bodies. The backend production request log records only a route family, status, and duration. Leave the frontend and API on the same origin rather than enabling credentialed cross-origin traffic. Buffering must stay off for SSE.

## Storage, migration, and recovery

Use a persistent local filesystem with room for SQLite, its WAL and shared-memory files, and backups. SQLite serializes writes and this app uses one process. Do not use vote-based replicas or multiple instances writing to one database mounted over a network filesystem. The app has per-process rate limits and SSE subscriptions; horizontal scaling would require shared limits and event delivery.

The database file cap applies to SQLite database pages, not the WAL or backups. Configure a filesystem quota or disk monitoring. Keep the endpoint byte budget larger than the maximum request plus metadata. Each endpoint also has a request count limit; the app evicts old requests as new ones exceed these budgets. Optional age retention removes claimed captures and replay records. Unclaimed legacy captures are exempt from age cleanup. Failed limit checks can return 429 or 507. Plan memory for two concurrent scrypt hashes (at least 512 MiB available to the process is a reasonable starting point), request buffers, and the Node runtime.

1. Stop or drain the service. Use the SQLite CLI backup command, for example `sqlite3 /var/lib/webhooklab/webhooklab.sqlite ".backup '/secure-backups/webhooklab-before-v3.sqlite'"`. Do not copy a live WAL-mode main file alone.
2. Verify the backup with `sqlite3 /secure-backups/webhooklab-before-v3.sqlite "PRAGMA integrity_check;"`. Protect backups with filesystem permissions and encryption where appropriate; they include credentials and captured data.
3. Run `npm run db:migrate` against the configured database. Migrations run in a transaction and refuse unknown future versions.
4. Start the service and have an operator claim legacy endpoints explicitly. To inspect unclaimed records on the host, run `SELECT id, created_at FROM endpoints WHERE owner_id IS NULL;` using SQLite in read-only mode. Treat IDs as sensitive.
5. To roll back an incompatible migration, stop the service and restore a verified **pre-migration backup into a fresh path**. Point the corresponding prior application release at that copy. Keep the newer database and WAL files for investigation or reconciliation. Restoring the old backup does not carry over captures or accounts created after it. Never downgrade SQLite's schema version marker to force an older release to start.

Sleeping or free-tier hosts can miss webhook deliveries or reset open SSE connections. Use a continuously running instance if delivery matters. Webhook senders may retry, but retries and their schedule vary by provider.

## Verification before exposing a deployment

- Run clean builds and test suites on the target OS. Verify a backup and restore on disposable storage.
- Check the public HTTPS certificate and redirects, secure cookie flags, log redaction, and direct backend network restrictions.
- Verify `/api/health` and `/api/ready`, then send a public test webhook with a provider signature and inspect the unchanged bytes as its owner.
- Test two independent accounts, foreign-Origin and missing-CSRF writes, cross-user history/export/SSE, logout, expiration, and receiver rotation.
- Confirm signup policy and quotas, and verify that password reset and replay are disabled in the bundled production server.
- Shut down the service with an SSE stream connected and check that connections close and the database reopens cleanly.

Build success and in-process security tests do not replace verification against a real HTTPS proxy and persistent storage.
