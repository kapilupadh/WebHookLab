# WebhookLab

WebhookLab is a local backend for inspecting HTTP webhooks. Create a receiver URL, point a sender at it, and use the API to see what arrived. Phase 1 includes endpoint creation, request capture, inspection, and persistence across restarts.

A webhook is an HTTP request that one system sends to another when an event occurs. For example, a payment provider can POST an event as soon as a payment succeeds. The receiver returns a 2xx response to acknowledge delivery. Senders may retry failed deliveries, so repeated requests can be normal. Signature checks often need the exact body bytes. Parsing JSON and serializing it again can change whitespace, encoding, or duplicate keys, so WebhookLab preserves the bytes before decoding anything for display.

## Getting started

Use Node.js 26 LTS (26.13 or later in the 26.x line) and npm. curl and jq are useful for the walkthrough.

```sh
npm install
cp .env.example .env
npm run dev
```

To run the compiled backend:

```sh
npm run build
npm start
```

Both entry points load `.env` if present. Exported environment variables take precedence. Relative database paths resolve from the working directory. Stop with Ctrl-C or SIGTERM. The server stops accepting connections, gives active connections up to five seconds to finish, and closes SQLite.

| Variable                | Default                    | Purpose                                                                                                     |
| ----------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `HOST`                  | `127.0.0.1`                | Listener address. Keep it on loopback for local use.                                                        |
| `PORT`                  | `3000`                     | Listener port, 1–65535.                                                                                     |
| `API_BASE_URL`          | `http://127.0.0.1:<PORT>`  | HTTP(S) origin advertised in receiver URLs. Set it explicitly when changing the port in the copied example. |
| `DATABASE_PATH`         | `./data/webhooklab.sqlite` | SQLite file path. Use `:memory:` only for disposable sessions.                                              |
| `MAX_BODY_BYTES`        | `1048576`                  | Maximum receiver body size in bytes, up to 10 MiB.                                                          |
| `MAX_ENDPOINTS`         | `100`                      | Maximum endpoints per database, up to 1000.                                                                 |
| `REQUESTS_PER_ENDPOINT` | `100`                      | Maximum retained requests per endpoint, up to 1000.                                                         |

## API

| Method and path                                                                        | Result                                                                                                |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET /api/health`                                                                      | `200` with `status` and a UTC `timestamp`.                                                            |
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

With either server command running on the default port:

```sh
base=http://127.0.0.1:3000
curl -fsS "$base/api/health"

endpoint=$(curl -fsS -X POST "$base/api/endpoints")
id=$(printf '%s' "$endpoint" | jq -r .id)
receiver=$(printf '%s' "$endpoint" | jq -r .receiverUrl)

curl -i -X POST "$receiver?source=demo&tag=one&tag=two" \
  -H 'Content-Type: application/json' \
  -H 'X-Event: demo.created' \
  --data-binary '{"event":"demo.created","hello":"world"}'

curl -fsS "$base/api/endpoints"
curl -fsS "$base/api/endpoints/$id"
history=$(curl -fsS "$base/api/endpoints/$id/requests?limit=10")
printf '%s\n' "$history" | jq .
request_id=$(printf '%s' "$history" | jq -r '.requests[0].id')
curl -fsS "$base/api/endpoints/$id/requests/$request_id" | jq .
```

Restart the server with the same database path and rerun the history and detail requests using the same IDs.

## Development

| Command                                   | Purpose                                                                                         |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `npm run dev`                             | Run TypeScript directly with Node watch mode.                                                   |
| `npm run build`                           | Compile strict TypeScript to ESM in `dist/`.                                                    |
| `npm start`                               | Start the compiled backend.                                                                     |
| `npm run typecheck`                       | Typecheck source and tests without emitting files.                                              |
| `npm run lint`                            | Run ESLint.                                                                                     |
| `npm run format` / `npm run format:check` | Apply or check Prettier formatting.                                                             |
| `npm test`                                | Run Vitest and Supertest. Uses isolated temporary databases. Supertest requires loopback binds. |

```text
src/
  app.ts                 Express configuration and route assembly
  server.ts              HTTP listener, protocol limits, and shutdown
  config.ts              Zod environment validation
  http.ts                Shared input validation, security headers, and errors
  db/
    database.ts          SQLite setup and versioned schema initialization
    repository.ts        Prepared queries, capture transactions, and retention
  routes/
    endpoints.ts         Endpoint and request inspection API
    webhooks.ts          Bounded raw-body ingestion
test/
  integration.test.ts    Supertest end-to-end tests over loopback
  in-process.test.ts     HTTP parsing and persistence without a listener
```

Node's built-in `node:sqlite` avoids a separate database service and npm native addon. Its synchronous statements suit a small local, single-process workload. SQLite uses WAL, foreign keys, and an endpoint/history index. Requests reference their endpoint with cascade deletion at the schema level. Capture and pruning run in one transaction. On startup, the app initializes version 1 in a transaction and refuses unknown schema versions. Older captures are evicted when a new capture exceeds retention for that endpoint. SQLite may reuse freed space without shrinking the file.

## Local use and Phase 2 handoff

The default listener binds to loopback. The inspection APIs have no authentication and expose stored headers, query values, and payloads to anyone who can reach them. Keep the backend local and use test payloads and disposable credentials. Full bodies and secret-bearing headers are excluded from default logs. CORS access is disabled, and endpoint creation rejects browser requests that declare a foreign origin.

Limits apply to the request target (8 KiB), initial header parsing (16 KiB), stored header and trailer fields (16 KiB combined), body bytes, endpoint count, and retained history. Size limits bound live records, and the SQLite file may retain previously allocated space. External senders cannot reach loopback directly. Phase 2 can add a frontend, authentication and authorization, replay, signature verification, and deployment. A public deployment would also need controls for sender abuse, data retention, and access to inspection data.
