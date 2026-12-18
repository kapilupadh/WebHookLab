import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { readConfig } from "../src/config.ts";
import {
  exchangeJson,
  exchangeWire,
  fixtureLogin,
  fixtureOrigin,
  fixturePassword,
} from "./wire.ts";

const origin = "\r\nOrigin: " + fixtureOrigin;

it("normalizes registration, rotates opaque sessions, rejects bad credentials, and revokes only the current session", async () => {
  const directory = mkdtempSync(".test-");
  const path = join(directory, "auth.sqlite");
  const instance = createApp(readConfig({ DATABASE_PATH: path }));
  const server = createServer(instance.app);
  try {
    const anonymous = await exchangeWire(server, "GET /api/auth/me HTTP/1.1");
    expect(anonymous.status).toBe(401);
    expect(
      (
        await exchangeJson(
          server,
          "POST",
          "/api/auth/register",
          { email: "bad@example.com", password: "short" },
          origin,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await exchangeJson(server, "POST", "/api/auth/register", {
          email: "a@example.com",
          password: fixturePassword,
        })
      ).status,
    ).toBe(403);
    const first = await fixtureLogin(server, " ALICE@Example.COM ");
    expect(first.user.email).toBe("alice@example.com");
    expect(
      (
        await exchangeJson(
          server,
          "POST",
          "/api/auth/register",
          { email: "alice@example.com", password: fixturePassword },
          origin,
        )
      ).status,
    ).toBe(409);
    const invalid = await exchangeJson(
      server,
      "POST",
      "/api/auth/login",
      { email: "alice@example.com", password: "incorrect" },
      origin,
    );
    expect(invalid.status).toBe(401);
    expect(invalid.body).toContain("invalid_credentials");
    const rotated = await exchangeJson(
      server,
      "POST",
      "/api/auth/login",
      { email: "alice@example.com", password: fixturePassword },
      origin + `\r\nCookie: ${first.cookie}`,
    );
    expect(rotated.status).toBe(200);
    expect(rotated.headers).toMatch(/HttpOnly; SameSite=Lax/i);
    const cookie = /^Set-Cookie: ([^;]+)/im.exec(rotated.headers)?.[1];
    expect(cookie).not.toBe(first.cookie);
    expect(
      (await exchangeWire(server, "GET /api/auth/me HTTP/1.1" + first.headers))
        .status,
    ).toBe(401);
    const also = await fixtureLogin(server, "alice@example.com");
    const { csrfToken } = JSON.parse(rotated.body);
    const cookieHeader = `\r\nCookie: ${cookie}`;
    expect(
      (
        await exchangeWire(
          server,
          "POST /api/auth/logout HTTP/1.1" + origin + cookieHeader,
        )
      ).status,
    ).toBe(403);
    const removed = await exchangeWire(
      server,
      "POST /api/auth/logout HTTP/1.1" +
        origin +
        cookieHeader +
        `\r\nX-CSRF-Token: ${csrfToken}`,
    );
    expect(removed.status).toBe(200);
    expect(
      (await exchangeWire(server, "GET /api/auth/me HTTP/1.1" + cookieHeader))
        .status,
    ).toBe(401);
    expect(
      (await exchangeWire(server, "GET /api/auth/me HTTP/1.1" + also.headers))
        .status,
    ).toBe(200);

    const reopened = createApp(readConfig({ DATABASE_PATH: path }));
    try {
      expect(
        (
          await exchangeWire(
            createServer(reopened.app),
            "GET /api/auth/me HTTP/1.1" + also.headers,
          )
        ).status,
      ).toBe(200);
    } finally {
      reopened.close();
    }

    const { DatabaseSync } = await import("node:sqlite");
    const persisted = new DatabaseSync(path);
    try {
      const stored = persisted
        .prepare("SELECT token_hash FROM sessions")
        .get()?.token_hash;
      expect(stored).toMatch(/^[a-f0-9]{64}$/);
      expect(also.cookie).not.toContain(String(stored));
      expect(
        persisted.prepare("SELECT password_hash FROM users").get()
          ?.password_hash,
      ).toMatch(/^scrypt-v1:/);
      persisted.exec("UPDATE sessions SET expires_at=0");
    } finally {
      persisted.close();
    }
    expect(
      (await exchangeWire(server, "GET /api/auth/me HTTP/1.1" + also.headers))
        .status,
    ).toBe(401);
  } finally {
    instance.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("isolates every endpoint-scoped operation and publicly captures bytes, signatures, and rotated receiver URLs", async () => {
  const onReplay = vi.fn().mockResolvedValue({
    status: 200,
    elapsedMs: 1,
    responseBytes: 0,
    error: null,
  });
  const operator = "o".repeat(40);
  const instance = createApp(
    readConfig({
      DATABASE_PATH: ":memory:",
      REPLAY_TOKEN: operator,
      REPLAY_ALLOWED_ORIGINS: "https://receiver.example.com",
      INGEST_PER_MINUTE: "2",
      ENDPOINTS_PER_USER: "1",
    }),
    onReplay,
  );
  const server = createServer(instance.app);
  const call = (
    method: string,
    path: string,
    headers = "",
    bytes = Buffer.alloc(0),
  ) => exchangeWire(server, `${method} ${path} HTTP/1.1${headers}`, bytes);
  try {
    expect((await call("POST", "/api/endpoints", origin)).status).toBe(401);
    const alice = await fixtureLogin(server, "alice@example.com");
    const bob = await fixtureLogin(server, "bob@example.com");
    expect(
      (
        await call(
          "POST",
          "/api/endpoints",
          alice.headers.replace(fixtureOrigin, "https://foreign.example.com"),
        )
      ).status,
    ).toBe(403);
    const created = await call("POST", "/api/endpoints", alice.headers);
    expect(created.status).toBe(201);
    const id: string = JSON.parse(created.body).id;
    expect((await call("POST", "/api/endpoints", alice.headers)).status).toBe(
      409,
    );
    expect((await call("POST", "/api/endpoints", bob.headers)).status).toBe(
      201,
    );
    const bytes = Buffer.from([0, 255, 85]);
    const request = await call(
      "POST",
      `/w/${id}`,
      "\r\nContent-Length: 3\r\nX-Hub-Signature-256: provider-signature" +
        `\r\nCookie: external=1; ${alice.cookie}\r\nX-CSRF-Token: ${alice.csrfToken}`,
      bytes,
    );
    expect(request.status).toBe(204);
    expect(request.body).toBe("");
    const history = await call(
      "GET",
      `/api/endpoints/${id}/requests`,
      alice.headers,
    );
    const requestId = JSON.parse(history.body).requests[0].id;
    const detail = await call(
      "GET",
      `/api/endpoints/${id}/requests/${requestId}`,
      alice.headers,
    );
    expect(JSON.parse(detail.body)).toMatchObject({
      bodyBase64: "AP9V",
      rawHeaders: expect.arrayContaining([
        "X-Hub-Signature-256",
        "provider-signature",
        "external=1",
      ]),
    });
    expect(detail.body).not.toContain(alice.cookie);
    expect(detail.body).not.toContain(alice.csrfToken);
    for (const path of [
      "",
      "/requests",
      `/requests/${requestId}`,
      `/requests/${requestId}/replays`,
      "/export?method=POST",
      "/response",
      "/events",
    ]) {
      expect(
        (await call("GET", `/api/endpoints/${id}${path}`, bob.headers)).status,
      ).toBe(404);
    }
    expect(
      JSON.parse((await call("GET", "/api/activity", bob.headers)).body),
    ).toMatchObject({ totalEndpoints: 1, recentRequests: [] });
    expect(
      (
        await exchangeJson(
          server,
          "PUT",
          `/api/endpoints/${id}/response`,
          {},
          bob.headers,
        )
      ).status,
    ).toBe(404);
    const replayPath = `/api/endpoints/${id}/requests/${requestId}/replays`;
    const replay = {
      destination: "https://receiver.example.com/fixture",
      confirmed: true,
    };
    expect(
      (
        await exchangeJson(
          server,
          "POST",
          replayPath,
          replay,
          bob.headers + `\r\nAuthorization: Bearer ${operator}`,
        )
      ).status,
    ).toBe(404);
    expect(
      (await exchangeJson(server, "POST", replayPath, replay, alice.headers))
        .status,
    ).toBe(401);
    expect(onReplay).not.toHaveBeenCalled();
    expect(
      (
        await exchangeJson(
          server,
          "POST",
          replayPath,
          replay,
          alice.headers + `\r\nAuthorization: Bearer ${operator}`,
        )
      ).status,
    ).toBe(201);
    expect(onReplay).toHaveBeenCalledTimes(1);
    expect(Buffer.from(onReplay.mock.calls[0]?.[3])).toEqual(bytes);

    let streamText = "";
    const stream = new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, done) {
        streamText += chunk.toString();
        done();
      },
    });
    Object.assign(stream, { remoteAddress: "127.0.0.1" });
    server.emit("connection", stream);
    stream.push(
      Buffer.from(
        `GET /api/endpoints/${id}/events HTTP/1.1\r\nHost: localhost${alice.headers}\r\nConnection: close\r\n\r\n`,
      ),
    );
    await vi.waitFor(() => expect(streamText).toContain("text/event-stream"));
    const rotated = await call(
      "POST",
      `/api/endpoints/${id}/rotate`,
      alice.headers,
    );
    const receiver = new URL(JSON.parse(rotated.body).receiverUrl).pathname;
    expect(receiver).not.toBe(`/w/${id}`);
    expect((await call("POST", `/w/${id}`)).status).toBe(404);
    expect((await call("POST", receiver)).status).toBe(204);
    expect(streamText).toContain("event: request.received");
    expect((await call("POST", receiver)).status).toBe(429);
    expect((await call("POST", "/api/auth/logout", alice.headers)).status).toBe(
      200,
    );
    await vi.waitFor(() => expect(stream.writableFinished).toBe(true));
    stream.destroy();
  } finally {
    instance.close();
  }
});

it("limits authentication attempts without enabling password reset in the default server", async () => {
  const instance = createApp(
    readConfig({ DATABASE_PATH: ":memory:", ALLOW_REGISTRATION: "false" }),
  );
  const server = createServer(instance.app);
  try {
    expect(
      (
        await exchangeJson(
          server,
          "POST",
          "/api/auth/reset/request",
          { email: "a@example.com" },
          origin,
        )
      ).status,
    ).toBe(404);
    for (let i = 0; i < 12; i++) {
      expect(
        (await exchangeJson(server, "POST", "/api/auth/register", {}, origin))
          .status,
      ).toBe(403);
    }
    expect(
      (await exchangeJson(server, "POST", "/api/auth/register", {}, origin))
        .status,
    ).toBe(429);
  } finally {
    instance.close();
  }
});

it("delivers private single-use reset tokens only through the configured adapter", async () => {
  const deliver = vi.fn().mockResolvedValue(undefined);
  const instance = createApp(
    readConfig({ DATABASE_PATH: ":memory:" }),
    undefined,
    deliver,
  );
  const server = createServer(instance.app);
  try {
    const old = await fixtureLogin(server, "reset@example.com");
    const delivery = await exchangeJson(
      server,
      "POST",
      "/api/auth/reset/request",
      { email: "reset@example.com" },
      origin,
    );
    expect(delivery.status).toBe(202);
    const token: string = deliver.mock.calls[0]?.[0].token;
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(delivery.body).not.toContain(token);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 21 * 60_000);
    try {
      expect(
        (
          await exchangeJson(
            server,
            "POST",
            "/api/auth/reset/complete",
            { token, password: fixturePassword },
            origin,
          )
        ).status,
      ).toBe(400);
    } finally {
      clock.mockRestore();
    }
    await exchangeJson(
      server,
      "POST",
      "/api/auth/reset/request",
      { email: "missing@example.com" },
      origin,
    );
    expect(deliver).toHaveBeenCalledTimes(1);
    await exchangeJson(
      server,
      "POST",
      "/api/auth/reset/request",
      { email: "reset@example.com" },
      origin,
    );
    const freshToken: string = deliver.mock.calls[1]?.[0].token;
    const replacement = {
      token: freshToken,
      password: "a new long example passphrase",
    };
    expect(
      (
        await exchangeJson(
          server,
          "POST",
          "/api/auth/reset/complete",
          replacement,
          origin,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await exchangeJson(
          server,
          "POST",
          "/api/auth/reset/complete",
          replacement,
          origin,
        )
      ).status,
    ).toBe(400);
    expect(
      (await exchangeWire(server, "GET /api/auth/me HTTP/1.1" + old.headers))
        .status,
    ).toBe(401);
  } finally {
    instance.close();
  }
});

it("requires the configured HTTPS proxy origin in production and issues a host-bound secure cookie", async () => {
  const directory = mkdtempSync(".test-");
  const instance = createApp(
    readConfig({
      NODE_ENV: "production",
      API_BASE_URL: "https://webhooks.example.com",
      TRUSTED_PROXY_CIDRS: "127.0.0.1/32",
      ALLOW_REGISTRATION: "true",
      DATABASE_PATH: join(directory, "prod.sqlite"),
    }),
  );
  const server = createServer(instance.app);
  const body = Buffer.from(
    JSON.stringify({ email: "prod@example.com", password: fixturePassword }),
  );
  const header = `POST /api/auth/register HTTP/1.1\r\nContent-Length: ${body.length}\r\nContent-Type: application/json\r\nOrigin: https://webhooks.example.com\r\nX-Forwarded-Proto: https`;
  try {
    expect(
      (
        await exchangeWire(server, header, body, {
          host: "webhooks.example.com",
          address: "203.0.113.7",
        })
      ).status,
    ).toBe(403);
    const created = await exchangeWire(server, header, body, {
      host: "webhooks.example.com",
    });
    expect(created.status).toBe(201);
    expect(created.headers).toMatch(
      /Set-Cookie: __Host-webhooklab=[a-f0-9]{64}; Path=\/; Expires=[^;]+; HttpOnly; Secure; SameSite=Lax/i,
    );
    expect(created.headers).toMatch(/Strict-Transport-Security/i);
    expect(created.headers).not.toMatch(/Access-Control-Allow-Origin|Domain=/i);
  } finally {
    instance.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
