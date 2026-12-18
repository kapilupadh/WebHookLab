import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import type { request } from "node:https";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  allowedReplayOrigins,
  createReplay,
  publicIPv4,
  validateReplay,
} from "../src/debug/replay.ts";
import { replayHeaders } from "../src/debug/headers.ts";

const destination = new URL("https://approved.example.com/a?b=2");
const allowed = allowedReplayOrigins(destination.origin);
const addresses = async () => [{ address: "8.8.8.8", family: 4 }];

function mockTransport(
  status: number,
  chunks: Buffer[],
  hang: boolean | "response" = false,
) {
  const end = vi.fn();
  const outbound = new EventEmitter();
  const response = Object.assign(new EventEmitter(), {
    statusCode: status,
    destroy: vi.fn(),
    setTimeout: vi.fn(),
  });
  const destroy = vi.fn((error: Error) => outbound.emit("error", error));
  const send = vi.fn(
    (_options: unknown, callback: (response: IncomingMessage) => void) =>
      Object.assign(outbound, {
        end(bytes: Uint8Array) {
          end(bytes);
          if (hang === true) return;
          queueMicrotask(() => {
            callback(response as unknown as IncomingMessage);
            if (hang === "response") return;
            for (const chunk of chunks) response.emit("data", chunk);
            response.emit("end");
          });
        },
        setTimeout: vi.fn(),
        destroy,
      }),
  );
  return {
    send,
    transport: send as unknown as typeof request,
    end,
    response,
    destroy,
  };
}

afterEach(() => vi.useRealTimers());

describe("outbound replay policy", () => {
  it("rejects unsafe URL forms and public hosts outside the exact opt-in allowlist", () => {
    for (const value of [
      "file:///etc/passwd",
      "http://approved.example.com",
      "https://localhost",
      "https://2130706433",
      "https://[::ffff:127.0.0.1]",
      "https://approved.example.com:444",
      "https://user:secret@approved.example.com",
      "https://localhost.example.net",
      "https://approved.example.com/#f",
    ])
      expect(() =>
        validateReplay(
          value,
          "POST",
          Buffer.alloc(0),
          allowed,
          "http://127.0.0.1",
        ),
      ).toThrow();
    expect(() =>
      validateReplay(
        destination.href,
        "POST",
        Buffer.alloc(0),
        allowed,
        destination.origin,
      ),
    ).toThrow();
    for (const value of [
      "127.0.0.1",
      "172.16.4.5",
      "100.100.100.200",
      "169.254.169.254",
      "168.63.129.16",
      "224.1.2.3",
      "0.5.6.7",
      "192.0.2.1",
      "::1",
    ])
      expect(publicIPv4(value)).toBe(false);
  });

  it("rejects mixed DNS answers and pins the connection without forwarding default secrets", async () => {
    const transport = mockTransport(200, [Buffer.from("ok")]);
    const mixed = createReplay(
      async () => [...(await addresses()), { address: "10.0.0.1", family: 4 }],
      transport.transport,
    );
    expect(
      (await mixed(destination, "POST", [], Buffer.alloc(0))).error,
    ).toMatch(/prohibited/);
    expect(transport.send).not.toHaveBeenCalled();
    const resolved = vi.fn(addresses);
    const replay = createReplay(resolved, transport.transport);
    const bytes = Buffer.from([0, 255, 4]);
    const headers = replayHeaders([
      ["Content-Type", "application/octet-stream"],
      ["Connection", "accept"],
      ["Accept", "*/*"],
      ["Cookie", "secret"],
      ["X-Token", "secret"],
    ]);
    expect(await replay(destination, "PATCH", headers, bytes)).toMatchObject({
      status: 200,
      error: null,
      responseBytes: 2,
    });
    expect(resolved).toHaveBeenCalledTimes(1);
    expect(transport.send).toHaveBeenCalledWith(
      expect.objectContaining({
        hostname: "8.8.8.8",
        servername: destination.hostname,
        path: "/a?b=2",
        agent: false,
        rejectUnauthorized: true,
        headers: [
          "Content-Type",
          "application/octet-stream",
          "Host",
          destination.hostname,
          "Content-Length",
          "3",
        ],
      }),
      expect.any(Function),
    );
    expect(transport.end).toHaveBeenCalledWith(bytes);
  });

  it("does not follow redirects and terminates oversized responses", async () => {
    const redirect = mockTransport(302, []);
    expect(
      (
        await createReplay(addresses, redirect.transport)(
          destination,
          "POST",
          [],
          Buffer.alloc(0),
        )
      ).error,
    ).toMatch(/not followed/);
    expect(redirect.send).toHaveBeenCalledTimes(1);
    expect(redirect.response.destroy).toHaveBeenCalled();
    const large = mockTransport(200, [Buffer.alloc(65_537)]);
    expect(
      await createReplay(addresses, large.transport)(
        destination,
        "POST",
        [],
        Buffer.alloc(0),
      ),
    ).toMatchObject({
      status: 200,
      responseBytes: 65_536,
      error: "Response exceeded 64 KiB",
    });
    expect(large.response.destroy).toHaveBeenCalled();
  });

  it("aborts a stalled response after headers", async () => {
    const stalled = mockTransport(200, [], "response");
    stalled.response.setTimeout.mockImplementation(
      (_timeout: number, timeout: () => void) => queueMicrotask(timeout),
    );
    const result = await createReplay(addresses, stalled.transport)(
      destination,
      "POST",
      [],
      Buffer.alloc(0),
    );
    expect(result).toMatchObject({ status: 200, error: "Response timed out" });
    expect(stalled.response.destroy).toHaveBeenCalled();
  });

  it("aborts a stalled connection and bounds an unresolved DNS lookup", async () => {
    vi.useFakeTimers();
    const stalled = mockTransport(200, [], true);
    const waiting = createReplay(addresses, stalled.transport)(
      destination,
      "POST",
      [],
      Buffer.alloc(0),
    );
    await vi.advanceTimersByTimeAsync(1501);
    expect((await waiting).error).toBe("Connection timed out");
    expect(stalled.destroy).toHaveBeenCalled();
    // Trigger the total abort deterministically without waiting for an OS DNS resolver.
    const total = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(total.signal);
    const dns = createReplay(() => new Promise(() => {}), stalled.transport);
    const unresolved = dns(destination, "POST", [], Buffer.alloc(0));
    total.abort();
    expect((await unresolved).error).toBe(
      "Replay reached the total time limit",
    );
    vi.restoreAllMocks();
  });
});
