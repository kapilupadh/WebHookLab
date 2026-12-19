import { createServer, IncomingMessage } from "node:http";
import type { Server } from "node:http";
import { Socket } from "node:net";
import { Duplex } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { readConfig } from "../src/config.ts";
import { readUpload } from "../src/security/uploads.ts";
import { exchangeWire, fixtureLogin } from "./wire.ts";

function upload(server: Server, receiver: string, first = "") {
  let wire = "";
  let resolve!: (value: string) => void;
  const done = new Promise<string>((callback) => {
    resolve = callback;
  });
  const socket = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      wire += chunk.toString();
      callback();
    },
    final(callback) {
      resolve(wire);
      callback();
    },
  });
  Object.assign(socket, { remoteAddress: "127.0.0.1" });
  server.emit("connection", socket);
  socket.push(
    Buffer.from(
      `POST /w/${receiver} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Length: 3\r\n\r\n${first}`,
    ),
  );
  return {
    socket,
    done,
    finish() {
      socket.push(Buffer.from("abc".slice(first.length)));
    },
  };
}

it("rejects concurrent uploads at endpoint and global limits and recovers both slots on disconnect", async () => {
  const instance = createApp(
    readConfig({
      DATABASE_PATH: ":memory:",
      UPLOAD_CONCURRENCY: "2",
      UPLOADS_PER_ENDPOINT: "1",
    }),
  );
  const server = createServer(instance.app);
  try {
    const session = await fixtureLogin(server, "uploads@example.com");
    async function create() {
      return JSON.parse(
        (
          await exchangeWire(
            server,
            "POST /api/endpoints HTTP/1.1" + session.headers,
          )
        ).body,
      ).id;
    }
    const a = await create();
    const b = await create();
    const c = await create();
    const one = upload(server, a, "a");
    const two = upload(server, b);
    await nextTurn();
    expect(await upload(server, a).done).toMatch(
      /^HTTP\/1.1 429[\s\S]*Retry-After: 1/i,
    );
    expect(await upload(server, c).done).toMatch(/^HTTP\/1.1 429/);
    one.socket.destroy();
    await nextTurn();
    const replacement = upload(server, a);
    replacement.finish();
    expect(await replacement.done).toMatch(/^HTTP\/1.1 204/);
    two.finish();
    expect(await two.done).toMatch(/^HTTP\/1.1 204/);
    const third = upload(server, c);
    third.finish();
    expect(await third.done).toMatch(/^HTTP\/1.1 204/);
    const history = await exchangeWire(
      server,
      `GET /api/endpoints/${a}/requests HTTP/1.1${session.headers}`,
    );
    expect(JSON.parse(history.body).requests).toHaveLength(1);
  } finally {
    instance.close();
  }
});

it("sends idle upload timeout, drops partial bytes, and accepts a new upload on that endpoint", async () => {
  const instance = createApp(
    readConfig({
      DATABASE_PATH: ":memory:",
      UPLOAD_CONCURRENCY: "1",
      UPLOADS_PER_ENDPOINT: "1",
      UPLOAD_IDLE_MS: "30",
      UPLOAD_DEADLINE_MS: "300",
    }),
  );
  const server = createServer(instance.app);
  try {
    const session = await fixtureLogin(server, "idle@example.com");
    const endpoint = JSON.parse(
      (
        await exchangeWire(
          server,
          "POST /api/endpoints HTTP/1.1" + session.headers,
        )
      ).body,
    ).id;
    const slow = upload(server, endpoint, "a");
    // Keep a referenced timer while the upload's own timers are unref'ed.
    const keepAlive = setTimeout(() => slow.socket.destroy(), 1000);
    try {
      expect(await slow.done).toMatch(/^HTTP\/1.1 408/);
    } finally {
      clearTimeout(keepAlive);
    }
    const fresh = upload(server, endpoint);
    fresh.finish();
    expect(await fresh.done).toMatch(/^HTTP\/1.1 204/);
    const history = await exchangeWire(
      server,
      `GET /api/endpoints/${endpoint}/requests HTTP/1.1${session.headers}`,
    );
    expect(JSON.parse(history.body).requests).toHaveLength(1);
  } finally {
    instance.close();
  }
});

it("times out a drip upload below the sustained byte rate even with no idle gap", async () => {
  vi.useFakeTimers();
  const req = new IncomingMessage(new Socket());
  try {
    const body = readUpload(req, 10_000, {
      idleMs: 2000,
      deadlineMs: 20000,
      minBytesPerSecond: 100,
    });
    const failure = expect(body).rejects.toMatchObject({ status: 408 });
    for (let i = 0; i < 5; i++) {
      req.emit("data", Buffer.from("slow"));
      await vi.advanceTimersByTimeAsync(1000);
    }
    await failure;
    expect(req.listenerCount("data")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    req.destroy();
    vi.useRealTimers();
  }
});

it("rejects impossible production allocations and excessive upload memory", () => {
  const production = {
    NODE_ENV: "production",
    API_BASE_URL: "https://example.com",
    TRUSTED_PROXY_CIDRS: "127.0.0.1/32",
  };
  expect(() => readConfig({ ...production, MAX_USERS: "9" })).toThrow(
    /MAX_ENDPOINTS/,
  );
  expect(() =>
    readConfig({ ...production, DATABASE_STORAGE_MIB: "512" }),
  ).toThrow(/25%/);
  expect(() =>
    readConfig({ MAX_BODY_BYTES: "10485760", UPLOAD_CONCURRENCY: "8" }),
  ).toThrow(/memory budget/);
  expect(readConfig(production)).toMatchObject({
    maxUsers: 8,
    endpointsPerUser: 4,
    maxEndpoints: 32,
  });
});

it("enforces a total deadline even while upload bytes keep arriving", async () => {
  vi.useFakeTimers();
  const req = new IncomingMessage(new Socket());
  try {
    const body = readUpload(req, 10_000, {
      idleMs: 2000,
      deadlineMs: 3000,
      minBytesPerSecond: 0,
    });
    const failure = expect(body).rejects.toMatchObject({ status: 408 });
    for (let i = 0; i < 3; i++) {
      req.emit("data", Buffer.from("still uploading"));
      await vi.advanceTimersByTimeAsync(1000);
    }
    await failure;
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    req.destroy();
    vi.useRealTimers();
  }
});
