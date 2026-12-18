# WebhookLab

WebhookLab is a local dashboard and API for inspecting HTTP webhooks. Create a receiver URL, point a sender at it, and inspect incoming requests as they arrive. SQLite retains request history across browser refreshes and backend restarts.

A webhook is an HTTP request that one system sends to another when an event occurs. For example, a payment provider can POST an event as soon as a payment succeeds. The receiver returns a 2xx response to acknowledge delivery. Senders may retry failed deliveries, so repeated requests can be normal. Signature checks often need the exact body bytes. Parsing JSON and serializing it again can change whitespace, encoding, or duplicate keys, so WebhookLab preserves the bytes before decoding anything for display.

## Getting started

Use Node.js 26 LTS (26.13 or later in the 26.x line) and npm. curl and jq are useful for the walkthrough.

```sh
npm ci
npm --prefix frontend ci
cp .env.example .env
cp frontend/.env.example frontend/.env
npm run dev
```

In a second terminal, start the frontend:

```sh
npm run dev:frontend
```

Open **http://127.0.0.1:5173**. Use that exact origin with the default `DASHBOARD_ORIGIN`. Register or sign in, click **Create endpoint**, then **Copy URL** on its detail page. Paste the URL into the curl command below. The new request appears in **Request history**. Select it to inspect **Body**, **Headers**, **Query**, or **Raw**. **Download exact bytes** saves the complete body, including binary or compressed payloads.

To run the compiled backend and build the dashboard bundle:

```sh
npm run build
npm run build:frontend
npm start
```

Both backend entry points load `.env` if present. Exported environment variables take precedence. Relative database paths resolve from the working directory. Stop with Ctrl-C or SIGTERM. The server stops accepting connections, gives active connections up to five seconds to finish, and closes SQLite.

| Variable                | Default                                               | Purpose                                                                                                     |
| ----------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `HOST`                  | `127.0.0.1`                                           | Listener address. Keep it on loopback for local use.                                                        |
| `PORT`                  | `3000`                                                | Listener port, 1–65535.                                                                                     |
| `API_BASE_URL`          | `http://127.0.0.1:<PORT>`                             | HTTP(S) origin advertised in receiver URLs. Set it explicitly when changing the port in the copied example. |
| `DASHBOARD_ORIGIN`      | Unset in code, `http://127.0.0.1:5173` in the example | Additional trusted browser origin for endpoint creation. Must match the origin in the address bar.          |
| `DATABASE_PATH`         | `./data/webhooklab.sqlite`                            | SQLite file path. Use `:memory:` only for disposable sessions.                                              |
| `MAX_BODY_BYTES`        | `1048576`                                             | Maximum receiver body size in bytes, up to 10 MiB.                                                          |
| `MAX_ENDPOINTS`         | `100`                                                 | Maximum endpoints per database, up to 1000.                                                                 |
| `REQUESTS_PER_ENDPOINT` | `100`                                                 | Maximum retained requests per endpoint, up to 1000.                                                         |

### Frontend settings

With the default settings, Express listens on `127.0.0.1:3000` and Vite listens on `127.0.0.1:5173`. The browser makes relative `/api` requests to Vite, which forwards them to Express without rewriting the browser's Origin. Express explicitly trusts the configured `DASHBOARD_ORIGIN` for browser writes. The copied receiver URL still points directly to `API_BASE_URL`.

| Variable           | Default                 | Purpose                                                                                                                          |
| ------------------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_API_BASE`    | `/api`                  | Browser-visible API prefix. Use a same-origin reverse proxy when serving the UI separately. Never put secrets in Vite variables. |
| `API_PROXY_TARGET` | `http://127.0.0.1:3000` | Server-side Vite proxy destination. Change it if the Express listener changes.                                                   |

The production UI bundle is written to `frontend/dist/`. For a local bundle preview, use `npm --prefix frontend run preview`, set the backend's `DASHBOARD_ORIGIN` to `http://127.0.0.1:4173`, and restart the backend. A static server used to serve the bundle needs SPA fallback to `index.html` for nested dashboard URLs and same-origin routing for `/api`.

## API

| Method and path                                                                        | Result                                                                                                |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET /api/health`                                                                      | `200` with `status` and a UTC `timestamp`.                                                            |
| `GET /api/activity`                                                                    | `200` with `totalEndpoints` and up to 12 `recentRequests` across all endpoints.                       |
| `GET /api/endpoints/:id/events`                                                        | SSE stream for the selected endpoint.                                                                 |
| `POST /api/endpoints`                                                                  | `201` with `id`, `receiverUrl`, and `createdAt`. No request body required. Returns `409` at capacity. |
| `GET /api/endpoints`                                                                   | `200` with `endpoints` and `nextOffset`.                                                              |
| `GET /api/endpoints/:id`                                                               | `200` with endpoint metadata.                                                                         |
| Methods such as `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS` on `/w/:id` | `204` with an empty response after SQLite commits the capture. `TRACE` and `CONNECT` are rejected.    |
| `GET /api/endpoints/:id/requests`                                                      | `200` with capture summaries, newest stored first, and `nextOffset`.                                  |
| `GET /api/endpoints/:id/requests/:requestId`                                           | `200` with the full capture.                                                                          |

Lists accept `limit` (1–100, default 25) and `offset` (0–999, default 0). A null `nextOffset` means the current page has no successor. New captures and retention can shift offset pages. Endpoint and request IDs are 48 lowercase hexadecimal characters. Invalid IDs or list parameters return `400`, unknown resources return `404`, oversized webhook bodies return `413`, long request targets return `414`, and oversized headers or trailers return `431`. Errors returned by the API use `{"error":{"code":"…","message":"…"}}`.

Request details include the method, path, UTC `receivedAt` timestamp, content type, byte count, and the exact unparsed `rawQuery` string. A missing query is null and a bare question mark is an empty string. The decoded `query` field contains ordered name/value pairs and preserves repeated names. `rawHeaders` and `rawTrailers` are alternating name/value arrays in the order Node supplied them, including duplicates and original name casing. HTTP transfer framing and literal header-line whitespace are handled by Node's HTTP parser.

Decode `bodyBase64` to recover the bytes. `bodyText` contains UTF-8 JSON, plain text, URL-encoded form data, and other `text/*` content when decodable. Binary, multipart, compressed, and unsupported text encodings remain available as Base64. JSON can be malformed and will still be captured. Compressed bodies are stored as received.

## End-to-end example

With the apps running on their default ports, create a local account in the dashboard. Sign in from a terminal to exercise the management API, then send a webhook with no session cookie:

```sh
base=http://127.0.0.1:3000
curl -fsS "$base/api/health"

umask 077
jar=$(mktemp)
trap 'rm -f "$jar"' EXIT
printf 'Account password: '
read -rs password
printf '\n'
login=$(printf '%s' "$password" | jq -Rs '{email:"developer@example.com",password:.}' |
  curl -fsS -c "$jar" -H "Origin: $base" -H 'Content-Type: application/json' \
    --data-binary @- "$base/api/auth/login")
unset password
csrf=$(printf '%s' "$login" | jq -r .csrfToken)

endpoint=$(curl -fsS -b "$jar" -H "Origin: $base" -H "X-CSRF-Token: $csrf" -X POST "$base/api/endpoints")
id=$(printf '%s' "$endpoint" | jq -r .id)
receiver=$(printf '%s' "$endpoint" | jq -r .receiverUrl)

curl -i -X POST "$receiver?source=demo&tag=one&tag=two" \
  -H 'Content-Type: application/json' \
  -H 'X-Event: demo.created' \
  --data-binary '{"event":"demo.created","hello":"world"}'

curl -fsS -b "$jar" "$base/api/endpoints"
curl -fsS -b "$jar" "$base/api/endpoints/$id"
history=$(curl -fsS -b "$jar" "$base/api/endpoints/$id/requests?limit=10")
printf '%s\n' "$history" | jq .
request_id=$(printf '%s' "$history" | jq -r '.requests[0].id')
curl -fsS -b "$jar" "$base/api/endpoints/$id/requests/$request_id" | jq .
```

Restart the server with the same database path and rerun the history and detail requests using the same IDs.

## Real-time updates

On an endpoint detail page, the browser opens one EventSource. After a capture commits, Express publishes a `request.received` event with JSON fields `endpointId` and `requestId`. It contains no headers, query values, or bodies. The dashboard coalesces repeat notifications and refreshes the selected history through the JSON API. It reconciles after reconnects and periodically as a fallback. Browsers without EventSource poll the selected history every 10 seconds. The dashboard overview refreshes its latest 12 captures every 15 seconds.

SSE is in-process and does not replay events. SQLite is authoritative, so reconnecting clients can load retained requests they missed. The server sends heartbeat comments every 15 seconds, caps concurrent streams at 64, closes stalled streams, and releases connections on disconnect or shutdown.

## Development

| Command                                   | Purpose                                                                                         |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `npm run dev`                             | Run TypeScript directly with Node watch mode.                                                   |
| `npm run build`                           | Compile strict TypeScript to ESM in `dist/`.                                                    |
| `npm start`                               | Start the compiled backend.                                                                     |
| `npm run typecheck`                       | Typecheck source and tests without emitting files.                                              |
| `npm run lint`                            | Run ESLint.                                                                                     |
| `npm run format` / `npm run format:check` | Apply or check Prettier formatting.                                                             |
| `npm run dev:frontend`                    | Run the Vite dashboard with its API proxy.                                                      |
| `npm run typecheck:frontend`              | Check frontend source, tests and config.                                                        |
| `npm run build:frontend`                  | Check TypeScript and produce the Vite bundle.                                                   |
| `npm run test:frontend`                   | Run React Testing Library tests with Vitest and jsdom.                                          |
| `npm test`                                | Run Vitest and Supertest. Uses isolated temporary databases. Supertest requires loopback binds. |

```text
src/
  app.ts                 Express configuration and route assembly
  server.ts              HTTP listener, protocol limits, and shutdown
  config.ts              Zod environment validation
  http.ts                Shared input validation, security headers, and errors
  events/                Endpoint-scoped SSE subscriptions
  db/
    database.ts          SQLite setup and versioned schema initialization
    repository.ts        Prepared queries, capture transactions, and retention
  routes/
    endpoints.ts         Endpoint and request inspection API
    webhooks.ts          Bounded raw-body ingestion
test/
  integration.test.ts    Supertest end-to-end tests over loopback
  in-process.test.ts     HTTP parsing, persistence and SSE without a listener
frontend/
  src/app.tsx            Routes, dashboard, endpoints, and history
  src/api.ts             Typed API requests and runtime response validation
  src/use-live.ts        EventSource lifecycle and history reconciliation
  src/inspector.tsx      Headers, query, text, JSON, and raw downloads
  src/ui.tsx             Shared controls and view states
  src/styles.css         Tailwind CSS and dashboard design tokens
  test/                  React Testing Library tests
```

Node's built-in `node:sqlite` avoids a separate database service and npm native addon. Its synchronous statements suit a small local, single-process workload. SQLite uses WAL, foreign keys, and an endpoint/history index. Requests reference their endpoint with cascade deletion at the schema level. Capture and pruning run in one transaction. On startup, the app initializes the schema and migrates supported versions 1 and 2 to version 3 in a transaction. Unknown schema versions are rejected. Older captures are evicted when a new capture exceeds retention for that endpoint. SQLite may reuse freed space without shrinking the file.

## Phase 3 debugging tools

- **Search and filter.** Search captured paths and combine HTTP method, media type, and UTC date filters. Search excludes headers, query values, and payloads. Media types match without parameters such as charset. Newest stored requests appear first. Live captures can shift offset pages.
- **Configure webhook response.** Open **Configure response**, choose a final status, set plain text or a JSON media type, and optionally add unique, non-reserved X-* response headers. Preview and save. A valid webhook is captured before the configured response is applied. **Reset to 204** restores the default empty response. Bodies are limited to 16 KiB.
- **Compare requests.** Select a capture, open **Compare**, and pick another request from the same endpoint on the current history page. The inspector shows added, removed, and changed fields. Non-text bodies use SHA-256 and byte counts. Text previews have a length limit, while equality reflects the exact bytes.
- **Export.** **Export history JSON** downloads at most 100 filtered summaries. **Export / cURL** downloads a capture with its exact Base64 body, and generates a command after you supply a destination. The default export keeps only ordinary representation headers. Other headers require an explicit opt-in. Query values and body data may still contain secrets.

Generated cURL commands use POSIX shell quoting for shells such as bash and zsh. For a request with a body, use **Download exact bytes** and run the command from the folder containing the named file. The command uses curl's binary upload mode. PowerShell and CMD require different quoting. Captured HEAD requests with a body cannot be exported as a cURL command. Generating a command does not send it.

### Replay setup and limits

Replay is disabled by default and always disabled with `NODE_ENV=production`. For local testing against an HTTPS destination you control, generate a private operator token:

```sh
node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'
```

Set `REPLAY_TOKEN` in the backend environment and set `REPLAY_ALLOWED_ORIGINS` to a comma-separated list of exact HTTPS origins on port 443. Restart the backend. Never put the token in a Vite environment variable.

Open **Replay** in the inspector, enter the complete destination URL, review and edit the outbound headers, enter the operator token, and confirm one send. The captured body is sent unchanged. Authorization, cookies, signatures, and other custom headers are excluded by default. The audit record stores the capture ID, destination origin, method, UTC attempt time, status, byte count, elapsed time, and a bounded error message. It omits the destination path and query, replay token, headers, and response body. History shows the latest 25 attempts for a capture, with up to 100 attempts retained per endpoint.

Replay connects only to a checked public IPv4 address for an allowlisted DNS name and verifies TLS against that name. Prohibited DNS results, literal IPs, embedded credentials, fragments, non-HTTPS URLs, nonstandard ports, and the configured receiver origin are rejected. IPv6 replay is unsupported. HTTP redirects are never followed. Limits are 1 MiB outbound, 64 KiB inbound, 8 KiB response headers, two concurrent sends, and four seconds total. Trailers are not replayed. A timeout or response limit does not undo a request the destination already received. The UI never retries a send automatically.

### Debug API additions

Management requires an authenticated owner session. Development additionally requires a loopback peer and Host. Production management and receivers are served only through the configured HTTPS origin. Replay remains disabled in production.

| Method and path                                       | Result                                                                                                                                                 |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/endpoints/:id/requests`                     | Existing history with optional `method`, `from`, `to`, `contentType`, and `q` filters. API date bounds are UTC ISO strings with millisecond precision. |
| `GET /api/endpoints/:id/export`                       | Filtered history summaries, up to 100 per call.                                                                                                        |
| `GET /api/endpoints/:id/response`                     | Saved response settings or `{"response":null}`.                                                                                                        |
| `PUT /api/endpoints/:id/response`                     | Save validated `status`, `contentType`, `body`, and `headers` name/value pairs.                                                                        |
| `DELETE /api/endpoints/:id/response`                  | Reset the receiver to empty HTTP 204.                                                                                                                  |
| `GET /api/endpoints/:id/requests/:requestId/replays`  | Replay availability and recent attempts.                                                                                                               |
| `POST /api/endpoints/:id/requests/:requestId/replays` | Replay using a bearer operator token and JSON with `destination`, `confirmed: true`, and optional edited header pairs.                                 |

```sh
curl -fsS -b "$jar" -H "Origin: $base" -H "X-CSRF-Token: $csrf" -X PUT "$base/api/endpoints/$id/response" \
  -H 'Content-Type: application/json' \
  --data '{"status":202,"contentType":"text/plain","body":"accepted","headers":[["X-Debug","test"]]}'
curl -fsS -b "$jar" "$base/api/endpoints/$id/requests?method=POST&contentType=application%2Fjson&limit=20"
```

### Migration and tests

Schema version 2 adds `endpoint_responses`, `replay_attempts`, and indexes for endpoint-scoped method, date, and replay lookups. Existing endpoint IDs and request BLOBs are preserved. Replay audit records can outlive capture retention and remain scoped to their endpoint.

Run `npm test` and `npm run test:frontend`. Where loopback binds are unavailable, `npx --no-install vitest run --exclude test/integration.test.ts` exercises HTTP, SQLite, migrations, and replay. Replay tests use mock DNS and transport and do not contact external servers. Use disposable credentials for local testing. Captures and exports can contain secrets even when authorization headers are omitted.

## Accounts and data ownership

Register and sign in from the dashboard. Account settings show the current identity and let users change their password or sign out. A password change revokes all existing sessions and opens a new current session. Passwords are salted using scrypt (N=131072, r=8, p=1). Sessions use random 256-bit cookie tokens, stored only as SHA-256 hashes server-side. Session tokens are never stored in browser localStorage. Production cookies are Secure, HttpOnly, host-bound, and SameSite=Lax. Management writes require an allowed Origin and, for authenticated operations, a session-bound CSRF header. The frontend and API must share an origin; cross-origin credentialed requests are unsupported.

| Method and path                        | Purpose                                                                                   |
| -------------------------------------- | ----------------------------------------------------------------------------------------- |
| `POST /api/auth/register`              | Register with email and a password of at least 15 characters, if registration is enabled. |
| `POST /api/auth/login`                 | Sign in and rotate the current session cookie.                                            |
| `GET /api/auth/me`                     | Get the current user, session expiry, and CSRF token.                                     |
| `POST /api/auth/logout`                | Revoke the current session.                                                               |
| `POST /api/auth/password`              | Change the password using the current password and rotate the session.                    |
| `POST /api/endpoints/:id/rotate`       | Generate a new public receiver URL and invalidate the old one.                            |
| `GET /api/health` and `GET /api/ready` | Liveness and a read-only SQLite readiness probe.                                          |

Password reset is off in the bundled server. The optional ResetDelivery adapter can integrate a real email provider. Only an embedding application that supplies an adapter mounts `POST /api/auth/reset/request` and `POST /api/auth/reset/complete`. Tokens are hashed, expire in 20 minutes, and are consumed once. Delivery receives the token privately. Reset responses and application logs omit it.

Schema version 3 adds users, sessions, password reset token storage, and endpoint ownership and receiver identifiers. Requests, response settings, and replay attempts inherit ownership through their endpoint. Existing endpoints stay unclaimed and their history stays hidden until an administrator assigns each endpoint explicitly. Public receiver URLs remain callable. Rotate a claimed endpoint from the dashboard when you need to retire its old URL.

```sh
npm run db:migrate
npm run db:claim -- developer@example.com ENDPOINT_ID
```

Back up the database first. Claim only endpoints whose ownership you can establish. The CLI refuses already claimed endpoints. See [Deployment and operations](docs/deployment.md) for configuration, HTTPS, backup, restore, and rollout checks.
