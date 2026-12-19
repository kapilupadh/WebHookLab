import type { IncomingMessage } from "node:http";
import { HttpError } from "../http.ts";

const rateWindowMs = 5000;

type UploadPolicy = {
  idleMs: number;
  deadlineMs: number;
  minBytesPerSecond: number;
};

export function createUploadSlots(globalLimit: number, endpointLimit: number) {
  const counts = new Map<string, number>();
  let active = 0;
  return {
    acquire(id: string) {
      const count = counts.get(id) ?? 0;
      if (active >= globalLimit || count >= endpointLimit) {
        throw new HttpError(
          429,
          "receiver_busy",
          "Too many simultaneous uploads",
        );
      }
      counts.set(id, count + 1);
      active += 1;
      return () => {
        active -= 1;
        const remaining = (counts.get(id) ?? 1) - 1;
        if (remaining) counts.set(id, remaining);
        else counts.delete(id);
      };
    },
  };
}

export function readUpload(
  req: IncomingMessage,
  limit: number,
  policy: UploadPolicy,
) {
  const length = req.headers["content-length"];
  const expected = length === undefined ? undefined : Number(length);
  const oversized = () =>
    new HttpError(
      413,
      "body_too_large",
      "Request body exceeds the configured limit",
    );
  if (expected !== undefined && expected > limit) throw oversized();

  return new Promise<Buffer>((resolve, reject) => {
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let used = 0;
    let previous = 0;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const timedOut = () =>
      new HttpError(
        408,
        "upload_timeout",
        "Upload exceeded the idle, rate, or total time limit",
      );

    function cleanup() {
      clearTimeout(idle);
      clearTimeout(deadline);
      clearInterval(rate);
      req.off("data", read);
      req.off("end", end);
      req.off("error", fail);
      req.off("close", closed);
    }
    function fail(error: unknown) {
      req.pause();
      cleanup();
      reject(error);
    }
    function closed() {
      fail(new HttpError(400, "upload_incomplete", "Upload was disconnected"));
    }
    function resetIdle() {
      clearTimeout(idle);
      idle = setTimeout(() => fail(timedOut()), policy.idleMs);
      idle.unref();
    }
    function read(chunk: Buffer) {
      const size = used + chunk.length;
      if (size > limit) {
        fail(oversized());
        return;
      }
      if (expected !== undefined && size > expected) {
        fail(
          new HttpError(
            400,
            "invalid_body",
            "Request body size does not match Content-Length",
          ),
        );
        return;
      }
      if (size > buffer.length) {
        const next = Buffer.allocUnsafe(
          expected ?? Math.min(limit, Math.max(size, 8192, buffer.length * 2)),
        );
        buffer.copy(next, 0, 0, used);
        buffer = next;
      }
      chunk.copy(buffer, used);
      used = size;
      resetIdle();
    }
    function end() {
      cleanup();
      if (expected !== undefined && used !== expected) {
        reject(
          new HttpError(
            400,
            "invalid_body",
            "Request body size does not match Content-Length",
          ),
        );
        return;
      }
      resolve(buffer.subarray(0, used));
    }

    const deadline = setTimeout(() => fail(timedOut()), policy.deadlineMs);
    deadline.unref();
    const rate =
      policy.minBytesPerSecond > 0
        ? setInterval(() => {
            if (
              used - previous <
              policy.minBytesPerSecond * (rateWindowMs / 1000)
            )
              fail(timedOut());
            previous = used;
          }, rateWindowMs)
        : undefined;
    rate?.unref();
    resetIdle();
    req.once("end", end);
    req.once("error", fail);
    req.once("close", closed);
    req.on("data", read);
    if (req.readableEnded) end();
    else if (req.destroyed) closed();
  });
}
