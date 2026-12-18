import type { Server } from "node:http";
import { Duplex } from "node:stream";
// Exercise Node's HTTP parser and the Express app through an in-memory transport.
export function exchangeWire(
  server: Server,
  headers: string,
  body = Buffer.alloc(0),
  options: { host?: string; address?: string } = {},
) {
  return new Promise<{ status: number; body: string; headers: string }>(
    (resolve, reject) => {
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
              headers: response.slice(0, response.indexOf("\r\n\r\n")),
              body: response.slice(response.indexOf("\r\n\r\n") + 4),
            });
          done();
        },
      });
      transport.on("error", reject);
      Object.assign(transport, {
        remoteAddress: options.address ?? "127.0.0.1",
      });
      server.emit("connection", transport);
      transport.push(
        Buffer.concat([
          Buffer.from(
            headers +
              `\r\nHost: ${options.host ?? "localhost"}\r\nConnection: close\r\n\r\n`,
          ),
          body,
        ]),
      );
    },
  );
}

export const fixturePassword = "fixture password with adequate length";
export const fixtureOrigin = "http://127.0.0.1:3000";

export function exchangeJson(
  server: Server,
  method: string,
  path: string,
  data: unknown,
  headers = "",
) {
  const value = Buffer.from(JSON.stringify(data));
  return exchangeWire(
    server,
    `${method} ${path} HTTP/1.1\r\nContent-Type: application/json\r\nContent-Length: ${value.length}${headers}`,
    value,
  );
}

export async function fixtureLogin(
  server: Server,
  email: string,
  origin = fixtureOrigin,
) {
  const credentials = { email, password: fixturePassword };
  const originHeader = `\r\nOrigin: ${origin}`;
  let result = await exchangeJson(
    server,
    "POST",
    "/api/auth/register",
    credentials,
    originHeader,
  );
  if (result.status === 409)
    result = await exchangeJson(
      server,
      "POST",
      "/api/auth/login",
      credentials,
      originHeader,
    );
  if (result.status !== 200 && result.status !== 201)
    throw new Error(
      `Fixture authentication failed: ${result.status} ${result.body}`,
    );
  const cookie = /^Set-Cookie: ([^;]+);/im.exec(result.headers)?.[1];
  if (!cookie) throw new Error("Fixture session cookie missing");
  const { user, csrfToken } = JSON.parse(result.body);
  return {
    user,
    cookie,
    csrfToken,
    headers: `\r\nCookie: ${cookie}\r\nX-CSRF-Token: ${csrfToken}${originHeader}`,
  };
}
