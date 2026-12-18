import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { performance } from "node:perf_hooks";
import { HttpError } from "../http.ts";
import type { ReplayResult } from "../db/repository.ts";

const deny = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  deny.addSubnet(network, prefix, "ipv4");

deny.addAddress("168.63.129.16", "ipv4");

export const publicIPv4 = (address: string) =>
  isIP(address) === 4 && !deny.check(address, "ipv4");
export const replayBodyLimit = 1024 * 1024;
const responseLimit = 65_536;
const allowedMethods = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
]);

function httpsURL(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(
      400,
      "invalid_replay_destination",
      "Enter an absolute HTTPS destination",
    );
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.port ||
    isIP(url.hostname) ||
    !url.hostname.includes(".") ||
    url.hostname.endsWith(".") ||
    /(?:^|\.)(localhost|local|internal|home|test|invalid|example)$/i.test(
      url.hostname,
    )
  ) {
    throw new HttpError(
      400,
      "invalid_replay_destination",
      "Use a public HTTPS DNS name on port 443 without credentials or a fragment",
    );
  }
  return url;
}

export function allowedReplayOrigins(value: string) {
  return new Set(
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => {
        const url = httpsURL(item);
        if (url.pathname !== "/" || url.search)
          throw new Error("REPLAY_ALLOWED_ORIGINS requires HTTPS origins only");
        return url.origin;
      }),
  );
}

export function validateReplay(
  destination: string,
  method: string,
  body: Uint8Array,
  origins: Set<string>,
  receiver: string,
) {
  if (
    !allowedMethods.has(method) ||
    ((method === "GET" || method === "HEAD") && body.length > 0)
  ) {
    throw new HttpError(
      400,
      "unsupported_replay_method",
      "This method or method/body combination cannot be replayed",
    );
  }
  if (body.length > replayBodyLimit)
    throw new HttpError(
      413,
      "replay_body_limit",
      "Replay bodies are limited to 1 MiB",
    );
  const url = httpsURL(destination);
  if (!origins.has(url.origin) || url.origin === receiver) {
    throw new HttpError(
      403,
      "replay_destination_denied",
      "Destination origin is not allowed",
    );
  }
  return url;
}

export function createReplay(
  resolveIPv4 = (host: string) => lookup(host, { all: true, family: 4 }),
  send = request,
) {
  return async (
    url: URL,
    method: string,
    headers: [string, string][],
    body: Uint8Array,
  ): Promise<ReplayResult> => {
    const started = performance.now();
    const total = AbortSignal.timeout(4_000);
    const expired = new Promise<never>((_resolve, reject) => {
      total.addEventListener("abort", () => reject(new Error("deadline")), {
        once: true,
      });
    });
    let status: number | null = null;
    let responseBytes = 0;
    let error: string | null = null;
    try {
      await Promise.race([
        expired,
        (async () => {
          const addresses = await resolveIPv4(url.hostname);
          const pinned = addresses[0]?.address;
          if (
            !pinned ||
            addresses.some(({ address }) => !publicIPv4(address))
          ) {
            error =
              "DNS returned a prohibited address or no public IPv4 address";
            return;
          }
          if (total.aborted) return;
          await new Promise<void>((resolve, reject) => {
            const outgoing = send(
              {
                hostname: pinned,
                port: 443,
                family: 4,
                servername: url.hostname,
                path: url.pathname + url.search,
                method,
                agent: false,
                rejectUnauthorized: true,
                checkServerIdentity: (_host, certificate) =>
                  checkServerIdentity(url.hostname, certificate),
                maxHeaderSize: 8192,
                signal: total,
                headers: [
                  ...headers.flat(),
                  "Host",
                  url.host,
                  "Content-Length",
                  String(body.length),
                ],
              },
              (response) => {
                clearTimeout(connection);
                status = response.statusCode ?? null;
                if (status !== null && status >= 300 && status < 400) {
                  error = "Redirect was not followed";
                  response.destroy();
                  resolve();
                  return;
                }
                response.setTimeout(1000, () => {
                  error = "Response timed out";
                  response.destroy();
                  resolve();
                });
                response.on("data", (chunk: Buffer) => {
                  responseBytes += chunk.length;
                  if (responseBytes > responseLimit) {
                    responseBytes = responseLimit;
                    error = "Response exceeded 64 KiB";
                    response.destroy();
                    resolve();
                  }
                });
                response.once("error", reject);
                response.once("aborted", () =>
                  reject(new Error("response aborted")),
                );
                response.once("end", resolve);
              },
            );
            const connection = setTimeout(() => {
              error = "Connection timed out";
              outgoing.destroy(new Error("connection timeout"));
            }, 1500);
            outgoing.once("socket", (socket) =>
              socket.once("secureConnect", () => clearTimeout(connection)),
            );
            outgoing.once("error", (failure) => {
              clearTimeout(connection);
              reject(failure);
            });
            outgoing.setTimeout(1500, () => {
              error = "Destination did not respond in time";
              outgoing.destroy(new Error("response timeout"));
            });
            outgoing.end(body);
          });
        })(),
      ]);
    } catch {
      error ??= total.aborted
        ? "Replay reached the total time limit"
        : "DNS, connection or response failed";
    }
    return {
      status,
      elapsedMs: Math.round(performance.now() - started),
      responseBytes,
      error,
    };
  };
}
