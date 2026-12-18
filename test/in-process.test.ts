import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { readConfig } from "../src/config.ts";

// Exercise Node's HTTP parser and the Express app through an in-memory transport.
function exchange(server: Server, headers: string, body = Buffer.alloc(0)) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const output: Buffer[] = [];
    const transport = new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, done) {
        output.push(chunk);
        done();
      },
      final(done) {
        const response = Buffer.concat(output).toString("utf8");
        const status = /^HTTP\/1\.1 (\d{3})/.exec(response);
        if (!status) reject(new Error("Missing HTTP response"));
        else
          resolve({
            status: Number(status[1]),
            body: response.slice(response.indexOf("\r\n\r\n") + 4),
          });
        done();
      },
    });
    transport.on("error", reject);
    server.emit("connection", transport);
    transport.push(
      Buffer.concat([
        Buffer.from(
          headers + "\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        ),
        body,
      ]),
    );
  });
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
    server.emit("connection", stream);
    stream.push(
      Buffer.from(
        `GET /api/endpoints/${id}/events HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`,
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
