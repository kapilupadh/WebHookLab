import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request as forward } from "node:http";
import type { Server } from "node:http";
import { request } from "node:https";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { connect, createSecureContext, TLSSocket } from "node:tls";
import { expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { readConfig } from "../src/config.ts";

function pair() {
  function channel(peer: () => Duplex) {
    return new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, done) {
        peer().push(chunk);
        done();
      },
      final(done) {
        peer().push(null);
        done();
      },
    });
  }
  const left: Duplex = channel(() => right);
  const right: Duplex = channel(() => left);
  return {
    left,
    right,
    close: () => {
      left.destroy();
      right.destroy();
    },
  };
}

function proxyTo(backend: Server) {
  return createServer((incoming, response) => {
    const transport = pair();
    Object.assign(transport.right, { remoteAddress: "127.0.0.1" });
    backend.emit("connection", transport.right);
    const headers = {
      ...incoming.headers,
      "x-forwarded-proto": "https",
      "x-forwarded-for": "198.51.100.20",
      connection: "close",
    };
    const upstream = forward(
      {
        method: incoming.method,
        path: incoming.url,
        headers,
        createConnection: () => transport.left,
      },
      (result) => {
        response.writeHead(result.statusCode ?? 502, result.headers);
        response.flushHeaders();
        result.pipe(response);
      },
    );
    response.once("close", () => {
      upstream.destroy();
      transport.close();
    });
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(502).end();
      else response.destroy();
    });
    incoming.pipe(upstream);
  });
}

it("verifies TLS and forwards secure auth, public capture and owner SSE across a representative streaming proxy", async () => {
  const directory = mkdtempSync(".test-");
  const certPath = join(directory, "localhost.pem");
  const keyPath = join(directory, "localhost.key");
  const path = join(directory, "proxy.sqlite");
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-keyout",
        keyPath,
        "-out",
        certPath,
      ],
      { stdio: "ignore" },
    );
    const cert = readFileSync(certPath);
    const context = createSecureContext({ cert, key: readFileSync(keyPath) });
    const origin = "https://localhost:8443";
    const config = readConfig({
      NODE_ENV: "production",
      API_BASE_URL: origin,
      TRUSTED_PROXY_CIDRS: "127.0.0.1/32",
      DATABASE_PATH: path,
      ALLOW_REGISTRATION: "true",
    });
    let instance = createApp(config);
    let proxy = proxyTo(createServer(instance.app));
    function send(
      method: string,
      route: string,
      headers: Record<string, string> = {},
      body = "",
      streaming?: () => void,
    ) {
      return new Promise<{
        status: number | undefined;
        headers: import("node:http").IncomingHttpHeaders;
        text: string;
      }>((resolve, reject) => {
        const transport = pair();
        const edge = new TLSSocket(transport.right, {
          isServer: true,
          secureContext: context,
        });
        edge.on("error", reject);
        proxy.emit("connection", edge);
        const client = request(
          {
            method,
            path: route,
            headers: {
              Host: "localhost:8443",
              Connection: "close",
              ...headers,
              ...(body
                ? { "Content-Length": String(Buffer.byteLength(body)) }
                : {}),
            },
            createConnection: () =>
              connect({
                socket: transport.left,
                servername: "localhost",
                ca: cert,
              }),
          },
          (response) => {
            streaming?.();
            let text = "";
            response.on("data", (chunk: Buffer) => {
              text += chunk.toString();
              if (
                route.endsWith("/events") &&
                text.includes("event: request.received")
              ) {
                finish();
                client.destroy();
              }
            });
            function finish() {
              resolve({
                status: response.statusCode,
                headers: response.headers,
                text,
              });
            }
            response.on("end", finish);
            response.on("error", reject);
          },
        );
        client.on("error", reject);
        client.once("close", () => {
          edge.destroy();
          transport.close();
        });
        client.end(body);
      });
    }
    async function register(email: string) {
      const result = await send(
        "POST",
        "/api/auth/register",
        {
          Origin: origin,
          "Content-Type": "application/json",
          "X-Forwarded-Proto": "http",
        },
        JSON.stringify({ email, password: "local HTTPS test passphrase" }),
      );
      expect(result.status).toBe(201);
      const cookie = result.headers["set-cookie"]?.[0] ?? "";
      expect(cookie).toMatch(
        /__Host-webhooklab=.*; HttpOnly; Secure; SameSite=Lax/,
      );
      return {
        Cookie: cookie.split(";")[0] ?? "",
        Origin: origin,
        "X-CSRF-Token": JSON.parse(result.text).csrfToken,
      };
    }
    try {
      const alice = await register("alice@example.com");
      const bob = await register("bob@example.com");
      expect(
        (
          await send("POST", "/api/endpoints", {
            Cookie: alice.Cookie,
            Origin: origin,
          })
        ).status,
      ).toBe(403);
      const created = await send("POST", "/api/endpoints", alice);
      expect(created.status).toBe(201);
      const { id, receiverUrl } = JSON.parse(created.text);
      expect(receiverUrl).toBe(`${origin}/w/${id}`);
      const route = `/api/endpoints/${id}`;
      expect((await send("GET", route + "/events", bob)).status).toBe(404);
      let subscribed!: () => void;
      const connected = new Promise<void>((resolve) => {
        subscribed = resolve;
      });
      const notification = send(
        "GET",
        route + "/events",
        alice,
        "",
        subscribed,
      );
      await connected;
      const delivered = await send(
        "POST",
        `/w/${id}`,
        { "X-Hub-Signature-256": "fixture-signature" },
        "example bytes",
      );
      expect(delivered.status).toBe(204);
      expect((await notification).text).toContain("event: request.received");
      expect((await send("GET", route + "/requests", bob)).status).toBe(404);
      instance.close();
      instance = createApp(config);
      proxy = proxyTo(createServer(instance.app));
      const history = await send("GET", route + "/requests", alice);
      expect(history.status).toBe(200);
      const requestId = JSON.parse(history.text).requests[0].id;
      const detail = await send("GET", route + "/requests/" + requestId, alice);
      expect(JSON.parse(detail.text)).toMatchObject({
        bodyBase64: Buffer.from("example bytes").toString("base64"),
      });
      const replay = await send(
        "GET",
        route + "/requests/" + requestId + "/replays",
        alice,
      );
      expect(JSON.parse(replay.text).enabled).toBe(false);
      expect((await send("POST", "/api/auth/logout", alice)).status).toBe(200);
      expect((await send("GET", route, alice)).status).toBe(401);
    } finally {
      instance.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
