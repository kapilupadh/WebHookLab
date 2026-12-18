import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest, createServer } from "node:http";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import supertest from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { readConfig } from "../src/config.ts";

let directory: string;
let config: ReturnType<typeof readConfig>;
let cookie: string;
let csrf: string;
let instance: ReturnType<typeof createApp> | undefined;

beforeEach(async () => {
  directory = mkdtempSync(".test-");
  config = readConfig({
    DATABASE_PATH: join(directory, "test.sqlite"),
    API_BASE_URL: "https://webhooks.example.test",
    MAX_BODY_BYTES: "256",
    REQUESTS_PER_ENDPOINT: "3",
    MAX_ENDPOINTS: "4",
  });
  instance = createApp(config);
  const login = await supertest(instance.app)
    .post("/api/auth/register")
    .set("Origin", config.apiBaseUrl)
    .send({
      email: "regression@example.com",
      password: "fixture password with adequate length",
    })
    .expect(201);
  const headers = login.headers["set-cookie"] as unknown as string[];
  cookie = headers[0]?.split(";")[0] ?? "";
  csrf = login.body.csrfToken;
});

afterEach(() => {
  instance?.close();
  rmSync(directory, { recursive: true, force: true });
});

function api() {
  if (!instance) throw new Error("Test application is closed");
  const client = supertest(instance.app);
  function send(
    method: "get" | "post" | "put" | "patch" | "delete" | "head" | "options",
    path: string,
  ) {
    const request = client[method](path);
    return path.startsWith("/api/")
      ? request
          .set("Origin", config.apiBaseUrl)
          .set("Cookie", cookie)
          .set("X-CSRF-Token", csrf)
      : request;
  }
  return {
    get: (path: string) => send("get", path),
    post: (path: string) => send("post", path),
    put: (path: string) => send("put", path),
    patch: (path: string) => send("patch", path),
    delete: (path: string) => send("delete", path),
    head: (path: string) => send("head", path),
    options: (path: string) => send("options", path),
  };
}

async function createEndpoint(): Promise<string> {
  const { body } = await api().post("/api/endpoints").expect(201);
  return body.id;
}

async function latestRequest(id: string) {
  const { body } = await api().get(`/api/endpoints/${id}/requests`).expect(200);
  return api()
    .get(`/api/endpoints/${id}/requests/${body.requests[0].id}`)
    .expect(200);
}

describe("management API", () => {
  it("returns health and a UTC timestamp with security headers", async () => {
    const { body, headers } = await api().get("/api/health").expect(200);
    expect(body.status).toBe("ok");
    expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
    expect(headers["cache-control"]).toBe("no-store");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-powered-by"]).toBeUndefined();
    expect(headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("creates unique endpoints, derives URLs from config, and lists and gets metadata", async () => {
    await api()
      .post("/api/endpoints")
      .set("Host", "untrusted.test")
      .expect(403);
    const first = await api().post("/api/endpoints").expect(201);
    const second = await createEndpoint();
    expect(first.body.id).toMatch(/^[a-f0-9]{48}$/);
    expect(second).not.toBe(first.body.id);
    expect(first.body.receiverUrl).toBe(
      `https://webhooks.example.test/w/${first.body.id}`,
    );
    expect(first.headers.location).toBe(`/api/endpoints/${first.body.id}`);
    await api().get(`/api/endpoints/${first.body.id}`).expect(200, first.body);
    const page = await api().get("/api/endpoints?limit=1").expect(200);
    expect(page.body.nextOffset).toBe(1);
    const remaining = await api()
      .get("/api/endpoints?limit=1&offset=1")
      .expect(200);
    expect(remaining.body.nextOffset).toBeNull();
    expect(
      [...page.body.endpoints, ...remaining.body.endpoints].map(
        (row) => row.id,
      ),
    ).toEqual(expect.arrayContaining([first.body.id, second]));
  });

  it("rejects invalid IDs and pagination with JSON errors and returns 404 for unknown resources", async () => {
    const missing = "f".repeat(48);
    await api()
      .get("/api/endpoints/no")
      .expect(400)
      .expect(({ body }) => expect(body.error.code).toBe("invalid_id"));
    await api().post("/w/%ZZ").expect(400);
    await api().post("/w/no").expect(404);
    await api().get(`/api/endpoints/${missing}`).expect(404);
    await api().get(`/api/endpoints/${missing}/requests`).expect(404);
    await api().post(`/w/${missing}`).expect(404);
    await api().get("/api/endpoints?limit=101").expect(400);
    await api().get("/api/endpoints?offset=1000").expect(400);
    await api().get("/api/endpoints?limit=1&limit=2").expect(400);
    await api().get("/api/endpoints?__proto__=x").expect(400);
    await api().get("/nothing").expect(404).expect("Content-Type", /json/);
    const id = await createEndpoint();
    await api().get(`/api/endpoints/${id}/requests/bad`).expect(400);
  });

  it("bounds endpoint creation and rejects cross-origin browser writes", async () => {
    await api()
      .post("/api/endpoints")
      .set("Origin", "https://untrusted.test")
      .expect(403);
    for (let index = 0; index < config.maxEndpoints; index++)
      await createEndpoint();
    await api().post("/api/endpoints").expect(409);
    const { body } = await api().get("/api/endpoints").expect(200);
    expect(body.endpoints).toHaveLength(config.maxEndpoints);
  });
});

describe("webhook capture", () => {
  it("captures unmodified JSON, duplicate query fields and raw headers", async () => {
    const id = await createEndpoint();
    const json = '{ "value": "π", "value": 3 }\n';
    await api()
      .post(`/w/${id}?x=a%2Bb&x=two+words&__proto__=ok&flag`)
      .set("X-Event", "test")
      .type("application/json")
      .send(json)
      .expect(204, "");
    const { body } = await latestRequest(id);
    expect(body).toMatchObject({
      endpointId: id,
      path: `/w/${id}`,
      method: "POST",
      rawQuery: "x=a%2Bb&x=two+words&__proto__=ok&flag",
      query: [
        ["x", "a+b"],
        ["x", "two words"],
        ["__proto__", "ok"],
        ["flag", ""],
      ],
      contentType: "application/json",
      bodyText: json,
      bodyBytes: Buffer.byteLength(json),
    });
    expect(new Date(body.receivedAt).toISOString()).toBe(body.receivedAt);
    expect(Buffer.from(body.bodyBase64, "base64")).toEqual(Buffer.from(json));
    expect(
      body.rawHeaders.slice(
        body.rawHeaders.indexOf("X-Event"),
        body.rawHeaders.indexOf("X-Event") + 2,
      ),
    ).toEqual(["X-Event", "test"]);
  });

  it.each([
    ["text/plain", "text with spaces\n", "text with spaces\n"],
    [
      "application/x-www-form-urlencoded",
      "a=1&a=2&msg=a%2Bb",
      "a=1&a=2&msg=a%2Bb",
    ],
    ["application/json", "{malformed-json", "{malformed-json"],
    ["application/octet-stream", Buffer.from([0, 255, 128, 13, 10]), null],
    ["text/plain", Buffer.from([0xff]), null],
    [
      "multipart/form-data; boundary=foo",
      '--foo\r\nContent-Disposition: form-data; name="x"\r\n\r\nx\r\n--foo--\r\n',
      null,
    ],
  ])("captures %s bodies verbatim", async (mediaType, payload, preview) => {
    const id = await createEndpoint();
    await api()
      .patch(`/w/${id}`)
      .set("Content-Type", mediaType)
      .send(payload)
      .expect(204);
    const { body } = await latestRequest(id);
    expect(Buffer.from(body.bodyBase64, "base64")).toEqual(
      Buffer.from(payload),
    );
    expect(body.bodyText).toBe(preview);
  });

  it("retains compressed bytes without decompression", async () => {
    const id = await createEndpoint();
    const compressed = gzipSync("payload");
    await api()
      .put(`/w/${id}`)
      .set("Content-Encoding", "gzip")
      .set("Content-Type", "text/plain")
      .send(compressed)
      .expect(204);
    const { body } = await latestRequest(id);
    expect(Buffer.from(body.bodyBase64, "base64")).toEqual(compressed);
    expect(body.bodyText).toBeNull();
  });

  it("records empty GET, DELETE, OPTIONS and HEAD requests", async () => {
    const id = await createEndpoint();
    for (const method of ["get", "delete", "options", "head"] as const) {
      await api()[method](`/w/${id}`).expect(204);
      const { body } = await latestRequest(id);
      expect(body).toMatchObject({
        method: method.toUpperCase(),
        rawQuery: null,
        bodyBytes: 0,
        bodyBase64: "",
      });
    }
  });

  it("rejects oversized fixed-length and chunked bodies without storing them", async () => {
    const id = await createEndpoint();
    await api().post(`/w/${id}`).type("text").send("x".repeat(257)).expect(413);
    await api().post(`/w/${id}`).type("text").send("x".repeat(256)).expect(204);
    if (!instance) throw new Error("Test application is closed");
    const server = createServer(instance.app);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing test server port");
      const status = await new Promise<number | undefined>(
        (resolve, reject) => {
          const request = httpRequest(
            {
              host: "127.0.0.1",
              port: address.port,
              path: `/w/${id}`,
              method: "POST",
              headers: { "Transfer-Encoding": "chunked" },
            },
            (response) => {
              response.resume();
              response.on("end", () => resolve(response.statusCode));
            },
          );
          request.on("error", reject);
          request.write("x".repeat(200));
          request.end("y".repeat(100));
        },
      );
      expect(status).toBe(413);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
    const { body } = await api()
      .get(`/api/endpoints/${id}/requests`)
      .expect(200);
    expect(
      body.requests.map((row: { bodyBytes: number }) => row.bodyBytes),
    ).toEqual([256]);
    await api()
      .post(`/w/${id}?x=${"a".repeat(8200)}`)
      .expect(414);
  });

  it("orders requests newest first, paginates, prunes and isolates endpoint histories", async () => {
    const id = await createEndpoint();
    const other = await createEndpoint();
    const requestIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      await api().post(`/w/${id}?i=${i}`).expect(204);
      requestIds.push((await latestRequest(id)).body.id);
    }
    const first = await api()
      .get(`/api/endpoints/${id}/requests?limit=2`)
      .expect(200);
    expect(first.body.requests.map((row: { id: string }) => row.id)).toEqual([
      requestIds[3],
      requestIds[2],
    ]);
    expect(first.body.nextOffset).toBe(2);
    const next = await api()
      .get(`/api/endpoints/${id}/requests?limit=2&offset=2`)
      .expect(200);
    expect(next.body.requests.map((row: { id: string }) => row.id)).toEqual([
      requestIds[1],
    ]);
    expect(next.body.nextOffset).toBeNull();
    await api()
      .get(`/api/endpoints/${id}/requests/${requestIds[0]}`)
      .expect(404);
    await api()
      .get(`/api/endpoints/${other}/requests/${requestIds[3]}`)
      .expect(404);
    await api()
      .get(`/api/endpoints/${other}/requests`)
      .expect(200, { requests: [], nextOffset: null });
  });

  it("reopens the database and reads the same endpoint and capture", async () => {
    const id = await createEndpoint();
    await api().post(`/w/${id}`).type("text").send("persist this").expect(204);
    const before = await latestRequest(id);
    instance?.close();
    instance = undefined;
    instance = createApp(config);
    await api().get(`/api/endpoints/${id}`).expect(200);
    expect((await latestRequest(id)).body).toEqual(before.body);
  });
});
