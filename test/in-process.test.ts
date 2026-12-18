import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { readConfig } from "../src/config.ts";

import { exchangeWire, fixtureLogin, fixtureOrigin } from "./wire.ts";
const sessions = new WeakMap<Server, ReturnType<typeof fixtureLogin>>();
function fixture(server: Server) {
  let session = sessions.get(server);
  if (!session) {
    session = fixtureLogin(server, "regression@example.com");
    sessions.set(server, session);
  }
  return session;
}
async function exchange(server: Server, head: string, body = Buffer.alloc(0)) {
  if (/^[A-Z]+ \/api\/(?:endpoints|activity)/.test(head)) {
    const { cookie, csrfToken } = await fixture(server);
    head += `\r\nCookie: ${cookie}\r\nX-CSRF-Token: ${csrfToken}`;
    if (!/\r\nOrigin:/i.test(head)) head += `\r\nOrigin: ${fixtureOrigin}`;
  }
  const { status, body: response } = await exchangeWire(server, head, body);
  return { status, body: response };
}

describe("in-process HTTP and database", () => {
  it("captures bytes, rejects oversize data, and reads history after reopening", async () => {
    const directory = mkdtempSync(".test-");
    const config = readConfig({
      DATABASE_PATH: join(directory, "test.sqlite"),
      MAX_BODY_BYTES: "16",
    });
    let instance = createApp(config);
    try {
      const server = createServer(instance.app);
      const health = await exchange(server, "GET /api/health HTTP/1.1");
      expect(health.status).toBe(200);
      expect(JSON.parse(health.body).status).toBe("ok");
      const created = await exchange(server, "POST /api/endpoints HTTP/1.1");
      expect(created.status).toBe(201);
      const { id } = JSON.parse(created.body);
      const bytes = Buffer.from([0, 255, 128, 10]);
      const capture = await exchange(
        server,
        [
          `POST /w/${id}?q=one&q=a%2Bb HTTP/1.1`,
          "Content-Type: application/octet-stream",
          "Content-Length: 4",
          "X-Test: one",
          "x-test: two",
        ].join("\r\n"),
        bytes,
      );
      expect(capture.status).toBe(204);
      const rejected = await exchange(
        server,
        `POST /w/${id} HTTP/1.1\r\nContent-Length: 17`,
        Buffer.alloc(17),
      );
      expect(rejected.status).toBe(413);
      instance.close();
      instance = createApp(config);
      const restarted = createServer(instance.app);
      const history = await exchange(
        restarted,
        `GET /api/endpoints/${id}/requests HTTP/1.1`,
      );
      expect(history.status, history.body).toBe(200);
      const { requests } = JSON.parse(history.body);
      expect(requests).toHaveLength(1);
      const details = await exchange(
        restarted,
        `GET /api/endpoints/${id}/requests/${requests[0].id} HTTP/1.1`,
      );
      expect(details.status).toBe(200);
      const saved = JSON.parse(details.body);
      expect(saved.query).toEqual([
        ["q", "one"],
        ["q", "a+b"],
      ]);
      expect(saved.rawHeaders).toEqual(
        expect.arrayContaining(["X-Test", "one", "x-test", "two"]),
      );
      expect(saved.bodyText).toBeNull();
      expect(Buffer.from(saved.bodyBase64, "base64")).toEqual(bytes);
    } finally {
      instance.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it("captures chunked text with trailers and keeps only the most recent requests", async () => {
    const instance = createApp(
      readConfig({
        DATABASE_PATH: ":memory:",
        MAX_BODY_BYTES: "8",
        REQUESTS_PER_ENDPOINT: "2",
      }),
    );
    try {
      const server = createServer(instance.app);
      const first = await exchange(server, "POST /api/endpoints HTTP/1.1");
      const second = await exchange(server, "POST /api/endpoints HTTP/1.1");
      const { id } = JSON.parse(first.body);
      const { id: otherId } = JSON.parse(second.body);
      expect(id).not.toBe(otherId);
      for (const method of ["GET", "DELETE"]) {
        const captured = await exchange(server, `${method} /w/${id} HTTP/1.1`);
        expect(captured.status).toBe(204);
      }
      const headers = `PATCH /w/${id}? HTTP/1.1\r\nTransfer-Encoding: chunked\r\nContent-Type: text/plain\r\nTrailer: X-Signed`;
      const captured = await exchange(
        server,
        headers,
        Buffer.from("2\r\nhi\r\n0\r\nX-Signed: yes\r\n\r\n"),
      );
      expect(captured.status).toBe(204);
      const oversized = await exchange(
        server,
        headers,
        Buffer.from("9\r\n123456789\r\n0\r\n\r\n"),
      );
      expect(oversized.status).toBe(413);
      const route = `/api/endpoints/${id}/requests`;
      const firstPage = JSON.parse(
        (await exchange(server, `GET ${route}?limit=1 HTTP/1.1`)).body,
      );
      expect(firstPage.nextOffset).toBe(1);
      expect(
        firstPage.requests.map((request: { method: string }) => request.method),
      ).toEqual(["PATCH"]);
      const secondPage = JSON.parse(
        (await exchange(server, `GET ${route}?limit=1&offset=1 HTTP/1.1`)).body,
      );
      expect(secondPage.nextOffset).toBeNull();
      expect(
        secondPage.requests.map(
          (request: { method: string }) => request.method,
        ),
      ).toEqual(["DELETE"]);
      const requestId = firstPage.requests[0].id;
      const details = await exchange(
        server,
        `GET ${route}/${requestId} HTTP/1.1`,
      );
      expect(JSON.parse(details.body)).toMatchObject({
        rawQuery: "",
        rawTrailers: ["X-Signed", "yes"],
        bodyText: "hi",
        bodyBase64: "aGk=",
      });
      const isolated = await exchange(
        server,
        `GET /api/endpoints/${otherId}/requests/${requestId} HTTP/1.1`,
      );
      expect(isolated.status).toBe(404);
      const invalid = await exchange(
        server,
        `GET ${route}?limit=1&limit=2 HTTP/1.1`,
      );
      expect(invalid.status).toBe(400);
    } finally {
      instance.close();
    }
  });
});

it("streams committed request IDs only to the selected endpoint and closes streams at shutdown", async () => {
  const instance = createApp(
    readConfig({
      DATABASE_PATH: ":memory:",
      DASHBOARD_ORIGIN: "http://127.0.0.1:5173",
    }),
  );
  const server = createServer(instance.app);
  let wire = "";
  const stream = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, done) {
      wire += chunk.toString();
      done();
    },
  });
  const opened = new Promise<void>((resolve) => {
    stream.once("resume", resolve);
  });
  try {
    const created = await exchange(
      server,
      "POST /api/endpoints HTTP/1.1\r\nOrigin: http://127.0.0.1:5173",
    );
    expect(created.status).toBe(201);
    const { id } = JSON.parse(created.body);
    const other = JSON.parse(
      (await exchange(server, "POST /api/endpoints HTTP/1.1")).body,
    ).id;
    const missing = await exchange(
      server,
      `GET /api/endpoints/${"0".repeat(48)}/events HTTP/1.1`,
    );
    expect(missing.status).toBe(404);
    Object.assign(stream, { remoteAddress: "127.0.0.1" });
    server.emit("connection", stream);
    const streamSession = await fixture(server);
    stream.push(
      Buffer.from(
        `GET /api/endpoints/${id}/events HTTP/1.1\r\nHost: localhost\r\nCookie: ${streamSession.cookie}\r\nConnection: close\r\n\r\n`,
      ),
    );
    await opened;
    const otherCapture = await exchange(server, `POST /w/${other} HTTP/1.1`);
    expect(otherCapture.status).toBe(204);
    expect(wire).toContain("text/event-stream");
    expect(wire).not.toContain("event: request.received");
    const capture = await exchange(
      server,
      `POST /w/${id} HTTP/1.1\r\nContent-Length: 3`,
      Buffer.from("abc"),
    );
    expect(capture.status).toBe(204);
    const notice = /event: request\.received\ndata: ([^\n]+)/.exec(wire);
    expect(notice).not.toBeNull();
    const event = JSON.parse(notice?.[1] ?? "{}");
    expect(event.endpointId).toBe(id);
    const detail = await exchange(
      server,
      `GET /api/endpoints/${id}/requests/${event.requestId} HTTP/1.1`,
    );
    expect(detail.status).toBe(200);
    expect(JSON.parse(detail.body).bodyBase64).toBe("YWJj");
    const activity = JSON.parse(
      (await exchange(server, "GET /api/activity HTTP/1.1")).body,
    );
    expect(activity.totalEndpoints).toBe(2);
    expect(
      activity.recentRequests.map(
        (item: { endpointId: string }) => item.endpointId,
      ),
    ).toEqual([id, other]);
    instance.closeStreams();
    await new Promise<void>((resolve) => {
      if (stream.writableFinished) resolve();
      else stream.once("finish", resolve);
    });
    const previous = wire;
    await exchange(server, `POST /w/${id} HTTP/1.1`);
    expect(wire).toBe(previous);
  } finally {
    instance.close();
    stream.destroy();
  }
});

it("combines endpoint-scoped filters and exports the same newest-first results", async () => {
  const instance = createApp(readConfig({ DATABASE_PATH: ":memory:" }));
  const server = createServer(instance.app);
  try {
    const id = JSON.parse(
      (await exchange(server, "POST /api/endpoints HTTP/1.1")).body,
    ).id;
    const other = JSON.parse(
      (await exchange(server, "POST /api/endpoints HTTP/1.1")).body,
    ).id;
    for (const [endpoint, method, type] of [
      [id, "POST", "application/json; charset=utf-8"],
      [id, "GET", "application/json"],
      [id, "POST", "text/plain"],
      [id, "POST", "APPLICATION/JSON"],
      [other, "POST", "application/json"],
    ])
      await exchange(
        server,
        `${method} /w/${endpoint} HTTP/1.1\r\nContent-Type: ${type}`,
      );
    const path = `/api/endpoints/${id}`;
    const filtered = `method=POST&contentType=application%2Fjson&from=2000-01-01T00%3A00%3A00.000Z&to=2099-01-01T00%3A00%3A00.000Z&q=%2Fw%2F&limit=1`;
    const page = JSON.parse(
      (await exchange(server, `GET ${path}/requests?${filtered} HTTP/1.1`))
        .body,
    );
    expect(page.requests).toHaveLength(1);
    expect(page.nextOffset).toBe(1);
    expect(page.requests[0]).toMatchObject({
      endpointId: id,
      method: "POST",
      contentType: "APPLICATION/JSON",
    });
    const older = JSON.parse(
      (
        await exchange(
          server,
          `GET ${path}/requests?${filtered}&offset=1 HTTP/1.1`,
        )
      ).body,
    );
    expect(older.requests[0].contentType).toBe(
      "application/json; charset=utf-8",
    );
    expect(older.nextOffset).toBeNull();
    const filteredOut = JSON.parse(
      (
        await exchange(
          server,
          `GET ${path}/requests?to=2000-01-01T00%3A00%3A00.000Z HTTP/1.1`,
        )
      ).body,
    );
    expect(filteredOut.requests).toEqual([]);
    const exported = JSON.parse(
      (await exchange(server, `GET ${path}/export?${filtered} HTTP/1.1`)).body,
    );
    expect(exported).toEqual({ endpointId: id, ...page });
    const foreignExport = await exchange(
      server,
      `GET /api/endpoints/${other}/export?method=POST HTTP/1.1`,
    );
    const foreignRequests = JSON.parse(foreignExport.body).requests;
    expect(foreignRequests).toHaveLength(1);
    expect(foreignRequests[0]).toMatchObject({ endpointId: other });
    expect(foreignRequests[0]).not.toHaveProperty("bodyBase64");
    expect(foreignRequests[0]).not.toHaveProperty("rawHeaders");
    expect(
      (await exchange(server, `GET ${path}/export?limit=101 HTTP/1.1`)).status,
    ).toBe(400);
    expect(
      (
        await exchange(
          server,
          `GET /api/endpoints/${"0".repeat(48)}/export HTTP/1.1`,
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await exchange(
          server,
          `GET ${path}/requests?method=POST&method=GET HTTP/1.1`,
        )
      ).status,
    ).toBe(400);
  } finally {
    instance.close();
  }
});

function jsonWire(method: string, path: string, value: unknown, headers = "") {
  const body = Buffer.from(JSON.stringify(value));
  return {
    body,
    head: `${method} ${path} HTTP/1.1\r\nContent-Type: application/json\r\nContent-Length: ${body.length}${headers}`,
  };
}

it("persists custom responses, rejects dangerous settings and preserves request capture", async () => {
  const directory = mkdtempSync(".test-");
  const config = readConfig({
    DATABASE_PATH: join(directory, "phase3.sqlite"),
  });
  let instance = createApp(config);
  try {
    const server = createServer(instance.app);
    const id = JSON.parse(
      (await exchange(server, "POST /api/endpoints HTTP/1.1")).body,
    ).id;
    const path = `/api/endpoints/${id}/response`;
    const response = {
      status: 202,
      contentType: "application/json",
      body: '{"accepted":true}',
      headers: [["X-Example", "validated"]],
    };
    for (const bad of [
      { ...response, status: 101 },
      { ...response, status: 204 },
      { ...response, headers: [["Connection", "close"]] },
      { ...response, headers: [["X-Frame-Options", "ALLOWALL"]] },
      { ...response, headers: [["X-Example", "a\r\nb"]] },
      { ...response, contentType: "text/html" },
    ]) {
      const wire = jsonWire("PUT", path, bad);
      expect((await exchange(server, wire.head, wire.body)).status).toBe(400);
    }
    const valid = jsonWire("PUT", path, response);
    expect((await exchange(server, valid.head, valid.body)).status).toBe(200);
    instance.close();
    instance = createApp(config);
    const reopened = createServer(instance.app);
    const result = await exchange(
      reopened,
      `POST /w/${id} HTTP/1.1\r\nContent-Length: 3`,
      Buffer.from("abc"),
    );
    expect(result).toEqual({ status: 202, body: response.body });
    const history = JSON.parse(
      (await exchange(reopened, `GET /api/endpoints/${id}/requests HTTP/1.1`))
        .body,
    );
    expect(history.requests[0].bodyBytes).toBe(3);
    expect((await exchange(reopened, `DELETE ${path} HTTP/1.1`)).status).toBe(
      200,
    );
    expect((await exchange(reopened, `POST /w/${id} HTTP/1.1`)).status).toBe(
      204,
    );
  } finally {
    instance.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("authorizes explicit replay, preserves bytes, and retains redacted audit metadata after reopening", async () => {
  const directory = mkdtempSync(".test-");
  const token = "a".repeat(40);
  const config = readConfig({
    DATABASE_PATH: join(directory, "audit.sqlite"),
    REPLAY_TOKEN: token,
    REPLAY_ALLOWED_ORIGINS: "https://approved.example.com",
  });
  const sends: {
    destination: string;
    method: string;
    headers: [string, string][];
    bytes: Buffer;
  }[] = [];
  const transport = async (
    url: URL,
    method: string,
    headers: [string, string][],
    bytes: Uint8Array,
  ) => {
    sends.push({
      destination: url.href,
      method,
      headers,
      bytes: Buffer.from(bytes),
    });
    return { status: 202, elapsedMs: 14, responseBytes: 2, error: null };
  };
  let instance = createApp(config, transport);
  try {
    const server = createServer(instance.app);
    const id = JSON.parse(
      (await exchange(server, "POST /api/endpoints HTTP/1.1")).body,
    ).id;
    const bytes = Buffer.from([255, 0, 85]);
    const captured = await exchange(
      server,
      `PATCH /w/${id} HTTP/1.1\r\nContent-Type: application/octet-stream\r\nAuthorization: Bearer captured\r\nCookie: token=a\r\nContent-Length: 3`,
      bytes,
    );
    expect(captured.status).toBe(204);
    const { requests } = JSON.parse(
      (await exchange(server, `GET /api/endpoints/${id}/requests HTTP/1.1`))
        .body,
    );
    const path = `/api/endpoints/${id}/requests/${requests[0].id}/replays`;
    const payload = {
      destination: "https://approved.example.com/private/path?key=secret",
      confirmed: true,
    };
    const auth = `\r\nAuthorization: Bearer ${token}`;
    const noAuth = jsonWire("POST", path, payload);
    expect((await exchange(server, noAuth.head, noAuth.body)).status).toBe(401);
    const noConfirm = jsonWire(
      "POST",
      path,
      { ...payload, confirmed: false },
      auth,
    );
    expect(
      (await exchange(server, noConfirm.head, noConfirm.body)).status,
    ).toBe(400);
    const blocked = jsonWire(
      "POST",
      path,
      { ...payload, destination: "https://127.0.0.1/x" },
      auth,
    );
    expect((await exchange(server, blocked.head, blocked.body)).status).toBe(
      400,
    );
    expect(sends).toHaveLength(0);
    const valid = jsonWire("POST", path, payload, auth);
    expect((await exchange(server, valid.head, valid.body)).status).toBe(201);
    expect(sends).toEqual([
      {
        destination: payload.destination,
        method: "PATCH",
        headers: [["Content-Type", "application/octet-stream"]],
        bytes,
      },
    ]);
    instance.close();
    instance = createApp({ ...config, replayToken: undefined }, transport);
    const reopened = createServer(instance.app);
    const audited = await exchange(reopened, `GET ${path} HTTP/1.1`);
    expect(audited.body).not.toContain("private/path");
    expect(audited.body).not.toContain("secret");
    expect(JSON.parse(audited.body)).toMatchObject({
      enabled: false,
      attempts: [
        {
          destinationOrigin: "https://approved.example.com",
          status: 202,
          elapsedMs: 14,
        },
      ],
    });
    expect((await exchange(reopened, valid.head, valid.body)).status).toBe(403);
  } finally {
    instance.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("migrates a populated version 1 SQLite database without altering IDs or bytes", async () => {
  const directory = mkdtempSync(".test-");
  const path = join(directory, "old.sqlite");
  const id = "a".repeat(48);
  const requestId = "b".repeat(48);
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path);
    try {
      db.exec(`
        CREATE TABLE endpoints (id TEXT PRIMARY KEY NOT NULL, created_at TEXT NOT NULL) STRICT;
        CREATE TABLE requests (sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
          endpoint_id TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
          received_at TEXT NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL, raw_query TEXT,
          headers TEXT NOT NULL, trailers TEXT NOT NULL, content_type TEXT, body BLOB NOT NULL) STRICT;
        CREATE INDEX endpoints_recent ON endpoints(created_at DESC, id DESC);
        CREATE INDEX requests_recent ON requests(endpoint_id, sequence DESC);
        PRAGMA user_version=1;
      `);
      db.prepare("INSERT INTO endpoints VALUES (?, ?)").run(
        id,
        "2026-12-18T08:00:00.000Z",
      );
      db.prepare(
        "INSERT INTO requests VALUES (1, ?, ?, ?, 'POST', '/original', NULL, '[]', '[]', NULL, ?)",
      ).run(
        requestId,
        id,
        "2026-12-18T08:00:00.000Z",
        Buffer.from([0, 255, 85]),
      );
    } finally {
      db.close();
    }
    const app = createApp(readConfig({ DATABASE_PATH: path }));
    try {
      const server = createServer(app.app);
      const denied = await exchange(
        server,
        `GET /api/endpoints/${id}/requests/${requestId} HTTP/1.1`,
      );
      expect(denied.status).toBe(404);
      const listed = await exchange(server, "GET /api/endpoints HTTP/1.1");
      expect(JSON.parse(listed.body).endpoints).toEqual([]);
      const { execFileSync } = await import("node:child_process");
      execFileSync(
        process.execPath,
        ["src/db/admin.ts", "claim", "regression@example.com", id],
        {
          env: { ...process.env, DATABASE_PATH: path, NODE_ENV: "test" },
        },
      );
      const result = await exchange(
        server,
        `GET /api/endpoints/${id}/requests/${requestId} HTTP/1.1`,
      );
      expect(result.status).toBe(200);
      expect(JSON.parse(result.body)).toMatchObject({
        id: requestId,
        endpointId: id,
        bodyBase64: "AP9V",
      });
      expect(
        (await exchange(server, `GET /api/endpoints/${id}/response HTTP/1.1`))
          .body,
      ).toBe('{"response":null}');
    } finally {
      app.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
